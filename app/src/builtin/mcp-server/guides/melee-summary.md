<!--
What read_guide answers for the topic melee: one page, with the full guide (melee.md) in parts. Same sources as there.
-->

# Melee maps in one page

A melee map is judged in play. Fair is the minimum: it also has to give players choices about where to go, what to
fight and when to expand. This page is the short form; the parts below hold the numbers, tables and reasons. Read a part when you
start on that kind of work.

| read_guide topic | What's in it |
| --- | --- |
| melee mistakes | What goes wrong most, and the tool against each. Read it before the first call |
| melee layout | Kinds of map, size, symmetry, ways between bases, path widths |
| melee economy | Gold mines, the natural and other expansions, lumber, shops |
| melee creeps | Camps: number, levels, colours, sight, Camp mode, the item drop table |
| melee terrain | What cliffs, water and ramps have to do on a melee map |
| melee checks | What to run before calling it finished, and what to do when a check fails |
| melee example | A small layout from an empty map, call by call |
| melee all | Everything in one answer (over 21,000 characters) |

## What always holds

- A style, sample map or theme from the user comes first: describe it with describe_style and skip the random layout idea below.
- Both halves alike: mirror on every tool. Compare map_info's mirror centre with the playable area's middle first; if they differ, give mirrorCentre "playable".
- Forest is walls with ways through them, not clumps on a field: reserve_area what stays open, then fill_forest.
- Camps stand in pockets off the routes, 1 or 2 ways in, everything but mine guards on Camp mode (camp on place_objects). The
  nearest is 1,750 to 2,250 from a start.
- Creeps come from list_objects (scope game, creeps, tileset map), by level. Drops (drops on place_objects) follow the table in melee creeps.
- A start's mine is 775 away with 12,500 gold; the nearest tree 550 to 690; 5 or 6 mines on a 1v1 map, every expansion guarded.
- Main bases stand on the map's usual cliff level. High ground is for the middle or a side.
- Measured numbers are a start, not a law, but have a reason when you leave them.

## Order of work

1. Plan one half on paper: bases, mines, ways, pockets for camps.
2. The ground: cliffs, water, heights. Finish the ground before you place objects: each terrain edit gets slower with every object standing on it.
3. Start locations and mines, then check_path between the bases.
4. reserve_area, fill_forest, then map_layout to look at the layout.
5. Roads and tiles, shops, camps, decoration last.
6. check_melee, fairness_report, list_drops, check_path. Fix the one thing a check names, and run it again.
