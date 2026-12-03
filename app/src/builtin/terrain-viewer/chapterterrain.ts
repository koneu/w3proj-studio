// A terrain file of another project inside the open one: a campaign chapter's (maps/<file>/map/war3map.w3e.txt) seen
// from its campaign project. The terrain editor works on the open project's own files (map/war3map.doo, war3mapUnits.doo,
// war3map.w3i, the regions, and the pathing, shadows and minimap it writes): opened there, a chapter's terrain would show
// none of its doodads and units and its saves would write the campaign's map/ folder. So it opens in its own project.

/** The project-relative folder holding the project whose terrain `path` is, when that isn't the open project's own
 *  (`maps/Forsaken08.w3x` for `maps/Forsaken08.w3x/map/war3map.w3e.txt`); null for the open project's own terrain or a
 *  file that isn't a project's terrain. Whether a project is there (its w3proj.toml) is the caller's to check. */
export function nestedTerrainProject(path: string): string | null {
  const m = /^(.+)\/map\/war3map\.w3e(?:\.txt)?$/i.exec(path.replace(/\\/g, "/"));
  return m ? m[1] : null;
}

/** What the terrain view of such a file says in place of the terrain. */
export function nestedTerrainText(folder: string): string {
  const name = folder.slice(folder.lastIndexOf("/") + 1);
  return `This is the terrain of ${name}, a map with a project of its own (a campaign chapter). Its doodads, units and ` +
    "regions, and the pathing, shadows and minimap made from them, are kept in that project, so its terrain is viewed " +
    "and edited there: here it would show none of them, and a save would write the campaign's files.";
}
