# Ground foliage (View > Foliage)

Branch feat/foliage, 2026-11-29, HD, slot 0, `--renderer software`. Studio: `builtin/terrain-viewer/foliage.ts`
(planning), `renderer.ts` (`ObjectBatch.fixed`), the setting `terrain.foliage.density`, app-smoke `foliage`. The
numbers: [tests/we-compare/foliage-counts.md](../../tests/we-compare/foliage-counts.md).

## What the World Editor does

- **The table**: `Environment\Foliage\Foliage.txt` (War3.w3mod), a section per tile id (`[Lgrs]`, `[blig]` for blight)
  with comma lists `Density`, `FoliageSnap`, `Model`, `WindStrength`, and `[FoliageGlobal] Displacement=1`. Its lists
  have quirks (Idrt's ends in a comma, Adrg's third path has no `.mdl`). The models (`Foliage_LS_Grass_00.mdx` …) and
  their `_Diffuse`/`_Normal`/`_ORM` textures are only in `_HD.w3mod` and `_DE.w3mod`: Classic has none. A
  `Environment\Foliage\Foliage.txt` imported into the map is ignored (fol-r: rocks instead of grass asked for, the
  game's grass and flowers drawn).
- **Two switches**: View > Foliage (Ctrl+F, checked by default) and Preferences > Video > Foliage (Off, Low, Medium,
  High; `WorldEditPreferences.txt [Video] Foliage=0..3`). Off draws nothing with the View item checked; "Reset Video
  Preferences to Defaults" leaves it at Off on the farm (a machine's own editor may have another: one had Low).
- **Amount**: per tile linear in the type's densities (patches of 8x8 tiles of Idrt, Adrg, Ldrg, Gdrt, Bdrg, and a 48x48
  Ldrg field; clumps counted as blobs of the picture with Foliage on against off, unprojected to the ground through the
  angle-304 camera fit, inside each patch's inner 7x7 tiles). The grass types gave 216 clumps on 1396.5 tile × density:
  0.155 a tile per unit if every blob is one clump. Low, Medium and High kept 11, 16 and 22 clumps of one view (0.5,
  0.75, 1), each level's clumps all at places of the next level's.
- **Places**: the same in every start, at every level and after toggling. Even: in the Ldrg field no two clumps nearer
  than about 100 (mean nearest 130), where clumps at random places would give a mean of 93.
- **Which tile**: a corner's (a lone Lgrs corner grows a patch about a tile across, 2x2 corners one of two tiles),
  following the ground textures' blend.
- **Ground**: slopes keep it (ramps of 20 to 70 degrees: the share of pixels it covers falls with the slope as the map
  area per pixel does, no cut-off); water doesn't stop it (clumps under 6 and 60 deep water); blight shows its own
  bones; the ground round a cliff, which shows the cliff type's ground tile (Ldrt for CLdi), has none.
- **Distance**: from a camera at 4000 the clumps reach the far edge of the view.
- **Wind**: the blades move between two pictures of one view (WindStrength); the models have no animation (one
  `Stand`, no node tracks), so it is the editor's shader. At High only: Low and Medium stand still (branch
  we-foliage-checks, 2026-12-05, a 48x48 Lgrs field of make-foliage.mjs `--tile 4:8,8,56,56`, no haze, fog or weather,
  `--look -1500,-1500,1400`, `--alone`: frames 1.2 to 16 s apart the same at Low and Medium; at High 3,000 to 11,000
  pixels changed by more than 30, mean 7,500, the same past 1.2 s). The changed pixels are single pixels at the tips
  (none with 4 changed neighbours): a tremble of about a pixel, 1 to 2 world units there, with no lean. Turtle Rock's
  frame pairs (122,972 pixels) were mostly its doodads' animation and drifting haze, not the grass.
- **Amount and tufts at Low** (the Lgrs field and HillsbradCreek, 700, 1600 and 3000 away; Foliage on against off
  outside game view, where Ctrl+F does nothing): the editor's blades are thin, crisp and olive at every distance, its
  tufts evenly spread, and its foliage darkens no ground (no shadow). Numbers: foliage.ts `FOLIAGE_MATCH`; Studio within
  15 % of the editor's amount and 20 % of its tuft count everywhere but one count (HillsbradCreek 3000 away, 207 tufts
  against 146). Before: tufts -43 % at 700, amount -63 % (field) and -68 % (HillsbradCreek) at 3000.

## What Studio does, and what differs

- View > Foliage (Ctrl+F, `w3.terrain.toggleFoliage`), on by default and in game view; `terrain.foliage.density` low
  (default), medium, high; HD and the 3.0 art only. A jittered grid per tile type (`FOLIAGE_JITTER` 0.9), one clump a
  cell at High, `FOLIAGE_PER_TILE` 0.16, Low and Medium keeping cells by a 4x4 ordered dither (Low a checkerboard);
  nearest corner's tile; cliff tiles bare; drawn without player colour (the ORM textures' alpha is 1 everywhere: as a
  team mask it painted the grass red), from the full-size texture at every distance (`FOLIAGE_MIP_CAP` 0), casting no
  shadow. The Ldrg field at High (fol-big, six views, whole pictures): 286 blobs against the editor's 298. Turtle Rock
  High, opening view, `--frame-cost`: 11.4 to 12.3 ms a frame against 10.7 before (+10 %).
- On the same views at High (blobs inside the patches): the grass patches and field 195 clumps against the editor's
  216, all blobs of the field's six pictures 288 against 298; a dense Lgrs patch covers 13.3 % of the pixels against
  12.6 % (the 12 grid cells 9.8 to 16.4 against 10.1 to 14.4). Blobs are smaller (median 1805 px against 2121 at
  0.155): the editor's tufts look a little fuller.
- HillsbradCreek's opening view at Low (`we-drive --pref Video/Foliage=1`, `app-drive --camera we`): 3.0 % of the
  pixels against 4.9 %; alike on the dry grass of the top row (1.0 to 6.0 against 0.2 to 4.3 by cell), less under its
  shallow water and near the camera (0.8 to 4.3 against 3.8 to 7.8: Studio's HD water hides more of the bed).
- Not matched: the places themselves (unknown generator), FoliageSnap (read as the largest tilt toward the slope in
  degrees; not measured), shadows (Studio's foliage casts into the sun's shadow map),
  a cliff type whose ground tile has foliage (CLgr: none on its cliff tiles, not measured).
- **The border** (branch fix-rain-grass, 2026-12-02, checker map, `--look -3600,0,1200,270,70,90`, editor
  `--pref Video/Foliage=1` against its picture with Foliage Off; Studio's lit pictures with View > Foliage on and
  off; foliage pixels = the two pictures differing by more than 30 in the channel sum, rows 0 to 260): in the fade
  (columns 870 to 900) the editor's clumps are about the ground's light (green 69 on ground of 71, 153 px; 2 px in
  840 to 870), Studio's were twice it (119 on 59, 747 px; 40 px further out), shaded as HD doodads by the shade at
  their origins without the ground's spread. Now per pixel as the ground (renderer.ts `edgeMode` "pixel"): 88 on
  78, 426 px, none in 840 to 870. Inside the map the clumps' colour was alike already (columns 900 to 1000: editor
  76, 137 on 4, 123; Studio 59, 140 on 6, 128). The open point's "blades the editor lacks" came from the editor's
  pictures taken with Foliage Off, its default on the farm.

## Cost

Planning (Node, all-Lgrs maps): 128x128 53 ms (Low), 256x256 225 ms, 480x480 0.5 s (High capped at `FOLIAGE_CAP`
400 000, 55 % kept). It runs 250 ms after the last ground edit, so a stroke plans once at its end. Drawing: one
instanced call per model, layer and run of chunks in view, the matrices uploaded once; `app-drive --frame-cost` (Xvfb,
software GL, 4 s each): HillsbradCreek opening view 24.1 ms a frame with Low (19 569 clumps, 2 436 in view), 25.4
without, 25.1 with High (38 831, 5 177); GoldRush High (47 629 clumps) 13.3 against 13.1 without from above, 12.9
against 11.9 at the opening view: within the runs' noise.
