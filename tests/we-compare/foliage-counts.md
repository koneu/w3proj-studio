# Foliage counts: the World Editor against Studio

Picture numbers of the HD ground foliage (branch feat/foliage, 2026-11-29; findings in
[docs/testing/foliage.md](../../docs/testing/foliage.md)). Not a we-compare spec: foliage is drawn, not saved.

**Maps** (`node tests/fixtures/we-specs/make-foliage.mjs <cli> <game> <out.w3x> …`, from flat.w3x, 64x64, level 2):

- fol-dens: `--ground Lrok,Idrt,Adrg,Ldrg,Gdrt,Bdrg --tile 1:8,40,16,48 --tile 2:24,40,32,48 --tile 3:40,40,48,48 --tile 4:8,16,16,24 --tile 5:24,16,32,24 --tile 3:40,16,48,24`
- fol-big: `--tile 2:8,8,56,56 --tile 3:24,24,24,24 --tile 3:32,24,32,24 --tile 3:24,32,24,32 --tile 3:32,32,32,32`
- fol-a: `--tile 4:16,44,16,44 --tile 4:24,44,25,45 --tile 4:34,38,41,45 --tile 5:16,20,23,27 --tile 2:34,20,41,27`

**Pictures**: each view with foliage on and off. Editor: `we-drive --pref Video/Foliage=3` (High; 1 for Low)
`--look X,Y,D` (angle 304), Ctrl+F for off. Studio: `app-drive --set terrain.foliage.density="high"
--set terrain.grid.default="none" --set terrain.minimap.panel=false --view-size 1184x844 --camera we:X,Y,D`,
`--command w3.terrain.toggleFoliage` for off.

**Counting**: a clump is a blob of the pixels whose summed RGB difference (on against off) is over 30, grown by a
9-pixel max filter, of 300 pixels or more (the bottom 60 rows left out: the editor's message lines); its centre is
unprojected to the ground at z 10 through the angle-304 fit (target y - 0.0993 D, distance 0.9127 D, pitch 57.2,
vertical fov 41.06) and counted inside the view's rect. Coverage: the share of pixels over 30, per grid cell.

## Levels (editor)

fol-big straight down (`--look -512,-239,1400,270`): Low 11, Medium 16, High 22 clumps in one picture; each level's
clumps all at places of the next level's.

## Patches: fol-dens at High, `--look X,Y,1400`, clumps inside X±448, Y±448 / in the whole picture

| Tile | Density | Look | Editor | Studio (0.14) |
|---|---|---|---|---|
| Idrt | 0.9 | -2560,1536 | 4 / 10 | 2 / 6 |
| Adrg | 1.5 | -512,1536 | 13 / 19 | 9 / 18 |
| Ldrg | 3.3 | 1536,1536 | 21 / 38 | 23 / 39 |
| Gdrt | 4 | -2560,-1536 | 22 / 39 | 18 / 23 |
| Bdrg | 3 | -512,-1536 | 25 / 41 | 19 / 36 |
| Ldrg | 3.3 | 1536,-1536 | 23 / 40 | 21 / 36 |

## Field: fol-big (48x48 tiles of Ldrg) at High, `--look X,Y,1400`

| Look | Editor | Studio (0.14) |
|---|---|---|
| -2304,-2304 | 22 / 50 | 19 / 47 |
| 1792,-2304 | 21 / 49 | 22 / 55 |
| -2304,1792 | 24 / 49 | 21 / 48 |
| 1792,1792 | 22 / 51 | 20 / 46 |
| -2304,-256 | 19 / 48 | 18 / 44 |
| 1792,-256 | 26 / 51 | 23 / 48 |

Editor nearest neighbours in the field: at least 102, mean 133 (random places would give a mean of 93).

**Fit**: grass inside the rects (Adrg, Bdrg, both Ldrg, the field) 216 in the editor on 1396.5 tile × density (0.155
a tile per unit), Studio 195 at 0.14 (247 at 0.155); whole pictures of the field 298 against 288.

## Coverage (% of pixels, cells row by row from the top)

- Lgrs patch of fol-a at High, `--look 704,1216,1000`, 4x3 cells: editor 12.8 13.7 14.4 11.9 / 14.4 12.5 12.3 14.4 /
  11.2 13.0 10.1 10.2 (12.6); Studio 14.1 16.2 16.4 14.8 / 13.5 10.0 14.5 12.7 / 11.9 9.8 12.5 13.3 (13.3).
- 10_w3c_251104_0950_HillsbradCreek.w3x at Low, the opening camera, 6x4 cells: editor 0.2 4.0 4.3 4.0 2.4 0.8 /
  2.4 3.5 3.2 3.2 8.3 9.9 / 6.3 3.3 7.3 7.3 5.9 8.2 / 3.8 5.7 7.8 5.4 4.7 4.6 (4.9); Studio 1.0 3.7 5.3 6.0 1.7 1.5 /
  1.9 2.7 3.1 2.6 5.9 2.8 / 1.4 2.3 2.8 3.2 5.1 3.8 / 1.2 0.8 2.2 1.2 3.3 4.3 (3.0).
