# Balance Table

Extension `w3.balanceTable`. The map's units in one table: damage per second of both attacks, hit points, armour, effective hit points against each attack type, cost, cost per DPS and per 100 hit points. Arithmetic in `src/lib/objects/balance.ts`.

## Data
Reads the Object Editor's data (open editors' unsaved changes included, else the saved files), the game's unit tables and the Gameplay Constants (map, campaign, game); writes nothing. Heroes are left out (their numbers depend on attributes and level); upgrades, auras and items aren't counted.

## Contributes
- Commands (1): w3.balanceTable.open
- Editors (1): w3.balanceTable
- Needs: w3.objectEditor

Full list: `extension.json` in this folder.
