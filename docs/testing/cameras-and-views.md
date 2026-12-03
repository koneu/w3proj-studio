# Cameras and views

Camera bounds, the default camera, camera objects, zoom and the View menu. Part of the [testing guide](../../TESTING.md); index in [README](README.md).

- **Enforce Camera Bounds** (Advanced menu, Ctrl+Shift+B: `--click 260,41`, `--click 310,411`; branch camera-bounds-we,
  2026-11-14, SD, `tests/fixtures/we-compare/camera-bounds.w3m`: the empty 64x64 map, camera bounds x ±2816, y -3328..2816,
  playable part to 3328, map to 4096; scripts, pictures and saves in `target/evidence/camera-bounds-we/` of that
  worktree). The switch is about camera objects only: with it on, the camera palette's Create Camera and Set Camera To
  Current View refuse a view whose target is outside the camera bounds with an "Error" box, "The current camera position
  is outside of the world camera bounds." (refused at 3000, 0; 2820, 0; 4096, 0; 0, 2900 with the eye inside; made at
  2816, 0; 2700, 0; 0, -3000 with the eye south of the map); off, all are made (specs `camera-bounds-create`,
  `camera-bounds-create-off`). Camera Properties puts a Target X typed past the bound on it without a word (3100 became
  2816; off it stayed 3100: spec `camera-bounds-typed`), and a camera dragged by its model (View > Camera Objects on, a
  click on bare ground first) from 2700 to 3117.1 with the switch off stopped at 2805.0 with it on, the last step short
  of the bound (2784.3 in a quicker drag: no spec, the steps the editor sees vary).
  Everything else is the same on and off: a paste past the bounds is placed (a footman at
  3070.8, 0, an LPcr at 3072.2, -510.5; spec `camera-bounds-paste`), objects already past them stay through a save, a
  unit pasted or nudged past the playable part is refused either way (footman stays at 3296), and the view: the arrow
  keys stop with the camera target on the map's edge (4096.0 right, 4096.0 up; after V for game view too, its state not read back), a right-button drag
  pans past the bounds (the middle button pans nothing), and a minimap click, View Entire Map and 20 wheel notches out
  give the same pictures (mean difference at most 0.06). Unit and Doodad Properties have no X or Y to type. The camera
  palette (`--key m`): Create Camera 1476,80, Create Free Camera 1476,100, View Selected Camera 1476,119, Set Camera To
  Current View 1476,139, rows from 1396,177 (13 px each); a button wants a click on the palette first (a row), and the
  arrow keys want the pointer over the view (`--move`). The status bar's Point reads the ground under the pointer; with
  the opening camera's angles at distance 3000 the pointer at 748,404 is the camera target, 300,404 is 1153.1 west of
  it, 748,750 is 927.8 south (how the target was read where the bar is empty off the map). Camera Properties (a row,
  Return) has Target X at 709,328 and OK at 684,727 of the display. A run that closed the editor with a module window
  open (the Sound Editor) leaves it over the next run's view in the shared farm; `--wait-ready` closes it (below, "A module window the editor reopens"). Studio: lib/terrain/cameras.ts `viewInCameraBounds`, `targetInCameraBounds`, wheelzoom.ts `heldPan`;
  app-smoke heightsLimits.

- **Projection for clicks**: with `--look X,Y,D` (angle 304, fov 70, rotation 90) a ground point maps to the display
  through TESTING's Studio-equivalent camera (target y - 0.0993 D, distance 0.9127 D, pitch 57.2, vertical fov 41.06,
  the view at 156,79): the status bar read (3713.9, 515.4) where (3712, 512) was aimed (`proj.py` in that folder).

- **The default camera when a map opens** is deterministic: the camera object with target = the terrain's centre
  (`offset + (corners - 1) * 64`), distance 3000, angle of attack 304, field of view 70, rotation 90 gives the same
  picture (mean difference under 1/255). It doesn't depend on the start locations, the camera bounds or the map size
  (eight test maps). In Studio's terms, at the view's 1184:844, fitted from a 256 grid of marked ground corners
  (0.5 px rms): `node scripts/app-drive.mjs … --terrain --camera "x=CX,y=CY-298,distance=2738,pitch=57.2,yaw=-90,fov=41.06"`
  (CX, CY the map's centre); Studio's picture with that camera fits back to the same numbers. For another camera of
  angle 304 and field of view 70 the numbers scale with its distance d (target `y - 0.0993 d`, distance `0.9127 d`).
  **Other angles of attack** (branch feat-hd-water-cube, 2026-11-29, HD, slot 2, `--renderer gpu`; `tests/fixtures/we-specs/
  make-camera-checker.mjs`: flat dry Lordaeron ground in 512-unit cells of Ldrt and Lgrs, `--compare-ready`, `--look
  center,1200,A`): Studio's four camera values were moved until its 8-pixel-blurred picture differed least from the
  editor's (mean absolute difference of the blurred pictures, 5.7 at the known 304 fit): 270 gave target `y - 0.1822 d`,
  distance 0.9739 d, pitch 89.95, fov 41.19 (8.4: the grass fringe differs most there); 320 `0.0763`, 0.9317, 40.83, 40.21
  (5.4); 340 `0.0628`, 0.9391, 20.37, 39.90 (5.0); 340 at distance 2400 gave 0.0622 and 0.9417 (the numbers do scale with d;
  21 over its far third, sky and map edge). `we-camera.mjs` FITS holds these rows and blends between them by the angle
  (`we:` now takes 270 to 340): held out, 330 gave 5.3, 290 8.2 and 280 at distance 800 8.5. **No pinhole camera explains
  them**: with the eye at the distance along the axis and any focal length, principal row, eye height, pitch offset or
  axis tilt, the four fits stayed 9 to 48 px off (the editor's off-centre view, target near row 325 at 304 but near row
  205 straight down). The cell edges' world positions: a tile's texture edge lies half a cell (-64) west and south of the
  corner's own position, in the editor and Studio alike.
  The editor puts the target above the middle of the view (an off-centre projection, at 0.385 of the height), which
  a centred camera matches only at this aspect.
  These fits were app-drive's `--camera we:` until 2026-12-03; they hold for the ground only (upright things came out 1.09
  to 1.19 times too tall at 304), see the next point.

- **The editor's own eye** (branch fix-we-camera, 2026-12-03, SD, `--renderer gpu`, game view; `tests/fixtures/we-specs/
  make-we-eye.mjs`: the camera checker bare and with obelisks COob on a staggered lattice; looks `100,50,D,A`): a pinhole
  with the eye at the distance from the target along the angle of attack, looking at the target. Across, tan 0.5079 to the
  view's edge; up and down, tan 0.3782 to 422 px (the editor's pixels 1.045 times as wide as high); the target in the middle
  column, on a row that depends on the angle only (the same at distance 800, 1200 and 1500): 219.8 at 270, 252.35 at 280,
  284.2 at 290, 313.9 at 300, 325.1 at 304, 340.8 at 310, 363.95 at 320, 382.85 at 330, 396.75 at 340, 406.1 at 350,
  407.9 at 355 (all 5-degree rows in we-camera.mjs WE_EYE; the offset's angle is about 0.7 + 9.57 (1 - cos pitch)
  degrees). Fitted from the bare ground (Studio's bare picture mapped through the ground plane to a candidate camera,
  5-px-blurred grey difference: free row, focal and centre column gave scale 1.000 up and down, 0.9925 across against
  the far-clip note's 4:3, centre column 592). `--camera we:` now is that eye: Studio's camera with the same target,
  distance and pitch 360 - angle, vertical field of view 41.433, and a lens after the projection (lib/terrain/cameras.ts
  ViewLens: sx 1.04461, cy 1 - 2 row / 844). Through it, against the editor's pictures: the ground within 0.1 px at
  304, 330 (800, 1200, 1500), 280 and 340 (1200); the obelisks' heights (picture minus the bare one, top to bottom row)
  0.987 to 1.009 of the editor's, tops and bottoms within 2 px, sides within 1 px (2 to 16 obelisks a look); the fitted
  stand-in before gave 1.081 to 1.088 at 304 and 1.025 to 1.062 at 330, tops 13 to 18 px high. Not measured: other
  fields of view, other view sizes (`we:` throws for a field of view but 70).

- **Free cameras** (branch feat/free-camera, 2026-11-26, SD; spec `tests/we-compare/camera-free.json`): Create Free Camera
  (1476,100) stores where the view's eye is: distance 1, target one unit ahead, Z the target's height itself (not over
  the ground, as a normal camera's Z offset is), Pos Absolute Z the eye's height; angles, field of view and clipping as Create Camera. Set Camera To Current View keeps a free
  camera free. Camera Properties shows X, Y, Z, Yaw, Pitch, Roll (no distance, no near clipping). View Selected Camera of
  one doesn't look through it: the view looks straight down (angle of attack 270) at the ground under it from its
  height (Studio's View looks through it, on purpose). The marker has one size (as a camera of distance about 384 with
  its arrow's tip at the free camera's target; from the selection circle, radius 36.8, and the model's length).
  On hills the editor's view sat lower than Studio's (37 and 33 units at 1792,2048 and 0,0 of AutumnLeaves, camera Z
  offset 0, distance 1500, angle of attack 304; free camera Pos Absolute Z 1493.49 at the first): a camera's target
  stands on the ground smoothed by a bell of 3.5 tiles, not on the ground (branch fix-hill-camera-height; the only
  kernel of those tried to fit both spots). Studio: lib/terrain/cameraground.ts `cameraGroundAt`, for the view's
  target and every camera's Z offset. **Water doesn't lift it** (branch fix-cam-lit-water, 2026-12-03, HD,
  `make-water-lake.mjs` lakes 20, 60 and 100 deep on ground 0; looks at the middle, 3 and 6 corners out and outside, distance
  350 to 1500, angle of attack 304 and 330, a free camera made from each view and saved): every free camera's Pos Absolute Z
  was distance × sin(angle) over 0 (0.00 to 0.04 off), and the shore lies on the same pixels in the editor's picture and
  Studio's (within 2 px at `--look 1024,256,1500` and `1792,256,800`). The models standing in the lake (footman, tree) sit
  30 to 36 px lower in the editor's picture than in Studio's there: not the camera's height; it was the old `we:` fit
  (through the editor's own eye their tops lie within 2 px: terrain-and-water.md, branch recheck-we-eye). Not measured:
  cliffs and the map's edge.

- **A new camera's clipping** (branch camera-farz-we, 2026-11-15, SD; specs `tests/we-compare/camera-farz.json`, input
  `camera-farz.w3m`: eight cameras at 0, 0 from 500 to 5000, every second with far 9000 / near 50): Create Camera, Create
  Free Camera and Set Camera To Current View give the camera the view's far and near clipping, never one from the
  distance. The view has far 50000, near 16 when a map opens (the empty map and 4v4_MountHyjal); View Selected Camera
  gives it that camera's, which stay through wheel zoom (x1.1 a notch) and arrow-key panning. Studio:
  lib/terrain/cameras.ts `ViewClipping`, set by the Cameras tab's View button.

- **Adjust Clipping, Ctrl and the wheel** (branch feat/camera-cutoff, 2026-11-23, SD, camera-farz.w3m and
  HillsbradCreek; spec `tests/we-compare/camera-cutoff.json`, `we-drive --wheel N+ctrl`): a notch of Wheel Down
  multiplies the view's far clipping by 1.1, Wheel Up divides it, in single precision (50000 → 45454.543), within 101
  and 100000 (also with the near clipping at 100); near clipping, distance and target stay, plain wheel notches leave
  the far one. Nothing shows the value; a map opened again (`--open`) starts at 50000 again. The far plane is a depth
  from the camera's own eye (distance d at the angle of attack), not a radius: a straight line across flat ground, 28
  notches nearer from the opening view (3467.6) cut camera-farz.w3m at row 102 of 844, where that depth meets the
  ground through the editor's projection (vertical focal about 1116 px, principal point at row 325.5; the grid's yellow
  lines at rows 180, 324, 499, 715). Black beyond it (game view: white), higher ground past it still drawn. Studio with
  the same eye (`app-drive --view-size 1184x1037 --camera x=0,y=0,distance=3000,pitch=56,yaw=-90,fov=49.84`, rows
  193 on as the editor's off-centre view) cut at row 101 to 102, its grid on the same rows; the we-compare picture camera
  (`we:` until 2026-12-03, a fitted stand-in with another eye) put the cut 49 px off at far 3415; `we:` is this eye now.
  View Entire Map sets the far clipping to twice its distance (HillsbradCreek: 20480, far 40960); zoomed out to the
  wheel's end (100000) the picture is all black. Studio: cameras.ts `stepFarClip`, `viewDepthRange`, the terrain view's
  `w3.terrain.camera.clipNearer` / `clipFarther` (Ctrl+Wheel Up / Down).

- **The camera's mouse drags** (branch feat/we-mouse-parity, 2026-11-29, SD, camera-farz.w3m's opening view; `we-drive --drag-button 3 [--drag-mod ctrl|shift|ctrl+shift]`, the camera read back through Create Camera; spec
  `tests/we-compare/camera-mouse.json`). File > Configure Controls doesn't open under Proton here (the click closes the
  menu, no window), so the bindings were found by trying every button with every modifier. The right button alone pans,
  with Ctrl it turns and tilts, with Shift it zooms, with Ctrl+Shift it moves the far clipping; Alt in any, the middle and
  the left buttons leave the camera (the middle button pans nothing). Amounts by pixels, not time (120 px in 100 ms and in
  1600 ms the same; more than about 75 px between two frames count 75: a 600 px drag in 400 ms at 10 frames a second
  gave 300): pan 120 px right 170.92 across, 120 down 252.08 along at distance 3000 (0.0004748 and 0.0007002 of the
  distance a pixel; 65.90 and 97.19 at 1156.63; the ground follows the pointer); Ctrl 120 px right the rotation -8.012
  (0.0668 degrees a pixel), 120 down the angle of attack -11.816 (0.0985), no clamp (304 down to 91, 14.9 after 351);
  Shift down zooms out about the camera target (it stays): the distance times 1 + 0.00035 a pixel per frame (3000 to 3128.26
  by four frames of 30 px, 3260.47 by four of 60, 1206.02 to 1107.95 by four of -60), across nothing; Ctrl+Shift down
  adds 0.00035 times the distance a pixel to the far clipping (126.0 per 120 px at 3000, 48.6 at 1156.63, at far 50000
  and 12120 alike), up takes it away, across nothing. The view's size can't be varied from we-drive (the editor keeps its
  window), so whether the amounts follow the view's size isn't known. Studio: viewmodes.ts `MOUSE_DRAG`, terrain-viewer
  bindings (Right Button, Ctrl+, Shift+, Ctrl+Shift+), they are in the Keyboard Shortcuts editor. Differences: Studio
  takes extra modifiers as the binding with fewer (Alt+Right pans, Ctrl+Alt+Right turns; the editor does nothing), and
  stops the tilt short of straight down and level.
- **Camera roll** (same branch; `we-drive --look x,y,distance,aoa,fov,rotation,roll`, flat.w3x, 0, -600 from 2000, roll
  0, 30, 90, 180, 330): the preview turns the picture about the point the camera target shows at (row 325 of 844: the
  zoom pivot), a positive roll turning the top toward the left; the start location's ring went (591.7, 149.6), (501.5,
  173.8), (409.6, 323.9), (591.3, 500.4), (682.6, 174.4), a rigid turn within 3 px. Studio had the other sign and turned
  about the view's middle; now `cameras.ts` `rollPoint` / `rollMatrix` (the finished picture turned), the ring at (501.7,
  174.1), (413.5, 325.6), (677.4, 176.5) for 30, 90 and -30.
- **The random object's question mark** (same branch; random-group-special.w3m, Cycle Random Groups - Next with auto cycle
  off, view 0, 0 from 2000): the mark floats above every drawn line, a plain footman's included; above a footman its bottom
  stands 37 px over the unit's ground point, above a fixed item (rat6, `make-random-group-input.mjs ... item`) 23 to 24; its
  height differs with the drawn model (a flying creep carries it far higher). Studio (branch feat-water-marks-creeps,
  2026-11-29): the mark now goes above every cycled line (before: random objects' lines only); `QUESTION_LIFT` unit 62 gives
  34 px (37 in the editor), item 53 gives 23 (90 gave 35; the old 1 to 7 px were another camera). Studio's mark was white
  where the editor's is red: **the mark is the owner's team colour** (branch feat-hd-water-cube, 2026-11-29, HD and SD,
  `random-group.w3m` with the group unit owned by Player 1 and by Player 3, Cycle Next: red and teal; a random-level
  creep, randomType 0, owned by Player 3 is drawn as a dragon under a teal mark, where Studio draws the mark alone). The
  model's texture is plain white with no team layer, so Studio multiplies it by the owner's colour (objects.ts
  `questionPaint`, the batch's paint as a unit's Tinting Color): the mark's pixels 201, 32, 14 against the editor's 215, 55,
  52 for Player 1, 6, 218, 172 against 62, 208, 178 for Player 3 (the editor's lighter, less saturated). Neutral owners aren't looked at.

- **Applying a camera object**: `--key m` (camera layer), `--click 1396,177` (the first camera in the palette's list,
  13 px per row), `--click 1476,119` (View Selected Camera). Three runs gave the same picture. `--look` does this:
  its cameras go into we-drive's copy of the map before the start (unpacked with the release CLI, war3map.w3c.json,
  packed again), one row each, then two parking cameras at the terrain's corners; after View Selected Camera the
  parking camera farther away is selected, which takes the selected camera's green circle out of the picture
  without moving the view. `--look center` on cliff.w3m (SD) gives the opening picture exactly (difference 0).

- **The Camera Objects layer** (`--view "Camera Objects=on"`, Ctrl+M; branch camera-layer, 2026-11-13, a copy of
  cliff.w3m with flat cameras of distance 500, 1000 and 2000, and 12b_RoC_Orc04Interlude's 28): one blue model per
  camera, a small movie camera with an arrow whose tip is the target, pointing along the camera's view and scaled by
  its distance (the camera's back 0.365 of it from the target; world-sized, so it grows as the view comes closer). No
  footprint or field of view on the ground. Lit by the map's light (blue under 12b's, light cyan on cliff.w3m's day).
  Studio's lib/terrain/cameras.ts `cameraMarkers` lines up within 2 px at the opening view. The colour (branch
  camera-tab-markers) fits one colour lit by the units' light as the lighting model gives it, without HD's response
  to it (renderer `setShapes`); with that response no one colour fits both maps. The camera layer (`m`) shows no
  models by itself (View > Camera Objects does), but a selected camera (its palette row) gets a pure green circle
  round its target on the ground (following hills), radius 0.096 of its distance; on cliff.w3m's bright grass it is
  hard to see by eye (find it by difference).
  Branch fix-specials-cameras-border (2026-11-29, SD, slot 4, checker map, `--look center,2000 --key m --click 1396,177`): the
  camera mode shows the selected camera's circle and no model with Camera Objects off, the models once it is on; the
  circle is 2 px wide (editor rows 239-240 above the target at 1184x844, side columns 4 px on the slanted part). Studio's
  Cameras tab now draws its models only while View > Camera Objects is on (the box stays free while the tab is open),
  and the circle as a pixel-exact two-pixel line (renderer `Ring.wide`, crispline.ts `widenPixels`): rows 238-239, within 1 px of
  the editor's. The editor's green is dimmer (86, 168, 33 over tan) than Studio's pure (0, 255, 0). Not looked at: raised
  ground, a camera seen from behind.
  Branch fix-cams-deepbed (2026-12-03, HD, `--renderer gpu`; plateau.w3x with a hill 384 high, a bell 4 corners wide,
  round 2048, 2048, and cameras of distance 2000 on flat ground, the plateau, the hill's top and its side; looks from
  behind at 2600 and 1200, View > Lighting on and off): **the model is the game's `Objects\CameraHelper\CameraHelper.mdx`**
  (one geoset on Textures\white.blp, geoset colour 79, 111, 247, filter mode 2 at alpha 0.5, 1107 long with its tip at
  the origin). Seen from behind it is a box taller than wide (44 by 61 px at 1200) with the reels' edges in a strip
  above it and the lens showing through (each face blended at 0.5, no depth written: a single face over the ground is
  about 0.7 blue, the box from behind nearly opaque). Studio now draws that model, read from the game at runtime
  (cameramodel.ts; cameras.ts' own parts without the game), scaled so its back lies at 0.365 of the distance; from
  behind its outline is 41 by 130 px against the editor's 44 by 119 (Studio's includes the arrowhead under the box).
  **Raised ground**: the marker stands on the ground itself (cameraground.ts `markerGroundAt`), not on the smoothed
  ground the view counts from: against Studio's flat-ground offset the hilltop camera's box sat 61 and 50 px lower with
  the smoothed ground, 21 and 10 px with the ground (the rest is the `we:` fit, which holds for the ground, not for
  points 600 up). **Lighting off**: the editor's marker keeps its colour on every face (91, 109, 232 over brown); Studio
  lights it as the ground then (GROUND_DEFAULT): 65, 111, 230 (was 56, 98, 203).
  Branch fix-cam-lit-water (2026-12-03, HD, `--renderer gpu`, Lighting on at 06:00 and off, Camera Objects on and off, the
  same maps in Studio as we-drive's copies with their `--look` cameras: plateau.w3x with the hill, 12b_RoC_Orc04Interlude
  and cliff.w3m with three cameras of distance 1500 to 2000): **the lit marker is lit, not unlit**: on cliff.w3m's own
  light (sun 1.95, shadow intensity 5.85) it is light cyan (box 168, 231, 255 against 79, 111, 246 unlit), under the game's
  Lordaeron and Ashenvale lights a little brighter than unlit. It takes an HD model's light plus the ground's lift by the
  shadow intensity (tone.ts `hdMarkerLight`). **It blends before the picture's curve, in linear light**: seen from the side
  over cliff.w3m's lit grass a single face lets half the grass through yet stays blue 255, which no blend of finished
  colours gives; with Lighting off the same face is 58, 123, 188 over grass 0, 133, 0 (half of it in linear light).
  **Only the faces turned to the eye are drawn** (one face from the side, not two). A box seen from behind looked opaque
  in these pictures because we-drive's `--look` cameras with the same target stand in front of it (each look adds a
  camera, the same look twice adds it twice): compare with the same cameras. Studio (renderer.ts `drawLinearShapes`,
  `shapeLight`; the model's geoset colour 79, 111, 247 instead of MARKER_RGB): box from behind lit 80, 114, 255 against
  87, 118, 255 (plateau), 78, 115, 255 against 83, 115, 255 (12b), 158, 225, 255 against 168, 231, 255 (cliff.w3m); unlit
  76, 109, 255 against 80, 110, 246; cliff.w3m's side views unlit 53, 121, 187 against 58, 123, 188, lit red 110 to 114
  against 122 to 147, green 231 to 236 against 241 to 255.

- **Wheel zoom** (branch wheel-zoom-pivot, 2026-11-13, cliff.w3m, SD): each notch changes the camera distance by 1.1
  and keeps the camera target fixed, the eye sliding along the ray to it, wherever the pointer is: three notches in
  with the pointer at the view's middle, top left and bottom right all expand about (593, 325.5) of the 1184x844
  view, the target's place in the off-centre projection (focus of expansion of matched patches, residual 1.5 px).
  Studio zooms about the same point (wheelzoom.ts `zoomStep`).

- **Keyboard zoom and the zoom's row** (branch key-zoom, 2026-11-13, cliff.w3m, SD; numbers and the patch matcher in
  `target/evidence/key-zoom/` of that worktree): Ctrl+Up and Ctrl+Down are a wheel notch exactly (Ctrl+Up then a notch
  out gives the opening picture back to the pixel, a notch in after Ctrl+Up's undo the Ctrl+Up picture), wherever the
  pointer is. Held, they step once per key repeat (400 ms: one step; 1500 ms: 22, the display's repeat starting after
  660 ms at 25 a second). Page Up and Down, the number pad's + and -, and Ctrl+Page Up don't zoom. `--screen` gave
  other view sizes (moving the window by X doesn't: the editor doesn't lay it out again): the zoom keeps the middle
  column's point at row 325.0 of an 844 high view, 222.6 of 592, 220.2 of 585 and 211.7 of 565, whatever the width:
  0.4057 h - 17.4 (within 0.3 px), not a share of the height (325.5 / 844 misses the small views by 6). Studio uses
  that row for wheel and keys (wheelzoom.ts `zoomPivotRow`).

- **The View menu** (`--view-menu`): Foliage, Doodads, Units, Water, Blight, Shadows, Lighting (L), Weather and
  Info Display are checked by default; Sky, Fog Effects, Light Ranges, Bloom, Ambient Occlusion, Grid, Camera Bounds,
  pathing, Regions and Camera Objects aren't. With game view on, these items are greyed and read as unchecked.
  G goes round the grids: none, large (yellow every 512), medium (white tiles, yellow every 4), small, none; the
  Grid item reads unchecked whatever is shown. B draws a thin light-blue line on the ground at the camera bounds
  (HillsbradCreek's west edge, mostly hidden behind trees). `--move` to the view's edge didn't scroll it in this
  display (checked 2026-11-10, SD).
