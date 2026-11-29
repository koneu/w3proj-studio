// The World Editor's Configure Controls commands for a palette's brush and the current player, as Studio's commands.
// The default keys are the World Editor's, read from its Configure Controls dialog (Terrain Editor tab) with we-drive
// (branch we-commands, 2026-11-29): Tools - Set Brush Size - 1, 2, 3, 5, 8 are Ctrl+1, Ctrl+2, Ctrl+3, Ctrl+4, Ctrl+5
// (sizes 4, 6 and 7 have no key); Set Brush Shape - Circle Ctrl+[, Square Ctrl+], Toggle Brush Shape Ctrl+6; Other - Set
// Current Player - 01 to 09 are 1 to 9, 10 is 0, 11 is -, 12 is =, Neutral Hostile [ and Neutral Passive ]. They are the
// terrain view's default bindings of the commands below (its extension.json, under terrainFocus); the open tab takes
// the key when it has that brush or player (TerrainToolGroupInstance.paletteCommand), else the key does what else it is
// bound to (- scales the selection, [ and ] turn it).

/** What a palette command asks of the open tab: a brush size, a brush shape (or the other one), a current player (the
 *  placement owner, 0-based as the map has it: Player 1 is 0, Neutral Hostile 24, Neutral Passive 27). */
export type PaletteCommand = { size: number } | { shape: "round" | "square" | "toggle" } | { player: number };

/** Each command and what it asks. */
export const PALETTE_COMMANDS: Readonly<Record<string, PaletteCommand>> = {
  "w3.terrain.brushSize1": { size: 1 },
  "w3.terrain.brushSize2": { size: 2 },
  "w3.terrain.brushSize3": { size: 3 },
  "w3.terrain.brushSize4": { size: 4 },
  "w3.terrain.brushSize5": { size: 5 },
  "w3.terrain.brushSize6": { size: 6 },
  "w3.terrain.brushSize7": { size: 7 },
  "w3.terrain.brushSize8": { size: 8 },
  "w3.terrain.brushShapeCircle": { shape: "round" },
  "w3.terrain.brushShapeSquare": { shape: "square" },
  "w3.terrain.toggleBrushShape": { shape: "toggle" },
  ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`w3.terrain.player${i + 1}`, { player: i }])),
  "w3.terrain.playerNeutralHostile": { player: 24 },
  "w3.terrain.playerNeutralPassive": { player: 27 },
};

/** The palette command of the first among `commands` (what a key is bound to, the winner first) that is one, or null. */
export function paletteCommandOf(commands: readonly string[]): PaletteCommand | null {
  for (const c of commands) if (Object.hasOwn(PALETTE_COMMANDS, c)) return PALETTE_COMMANDS[c];
  return null;
}
