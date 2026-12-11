# Test recordings (Test Map: Record Unit Paths)

A replay (`.w3g`) holds what players ordered, not where units were or died. With the setting `testMap.recordUnits` on
(command "Test Map: Record Unit Paths (On/Off)"), Test Map packs a **test copy** of the project into `build/test/<map>`
whose script has a small recorder added; the game writes what it sees into files, and "Replay: Open Recorded Test…"
draws them on the terrain view's Replay layer: each unit's path up to the scrubber's time and a cross where it died, with
a replay's orders as dots over them when one is open too.

Code: `app/src/lib/script/recorder.ts` (the recorder, JASS and Lua), `app/src/lib/recording.ts` (names, reading, tracks),
`app/src-tauri/src/commands/recording.rs` (listing and size-capped reads), `crates/w3proj/src/project/pack.rs`
(`pack_with_script`: the script replaced in one packed map, refused when the project's script changed since it was read
and, in the app's backend, for the release output).

A second setting, `testMap.traceTriggers` (command "Test Map: Trace Triggers (On/Off)"), adds the **trigger trace** to the
test copy: which trigger fired at which game time. It works with or without the unit paths and uses the same files.

## Where the recorder goes, and where it never goes

- Only the test copy gets it: the backend's `project_pack` takes the replaced script for an output other than the
  project's release output. The project's own files, Pack, Pack As, Release and the command Pack into Game's Maps never
  get it (only Test Map's own "Pack into Game's Maps" button under Proton, with the setting on, packs the test copy
  there); app-smoke `testRecorder` checks the project, a pack and a release for `w3ps_rec_`.
- JASS: its globals right after the script's `globals` line, its functions before `function main`, and
  `call w3ps_rec_Init()` as main's first statement after its locals. Lua: a `do … end` block appended, everything local
  but `w3ps_rec_init`, and `main` wrapped to call it after itself.
- It only reads the game (no unit, selection, player or game state is changed): a periodic timer, a group it reuses, a
  hashtable of what it saw last, a death trigger, and a timer that runs as the game's clock. Its handles live as long as
  the game, in globals, so the app's `leaks` lint stays silent on it.

## Files

The game writes them through `PreloadGenClear`, `PreloadGenStart`, `Preload("…")` and `PreloadGenEnd(path)` under its
user folder (Documents\Warcraft III, under Proton the prefix's):

    CustomMapData\w3proj-studio\<key>-<run>-<n>.txt

- `key`: the map's file name without folder and `.w3x`/`.w3m`, lower case, characters other than `a-z0-9_` as `_`, at
  most 40 characters (`recordingKey`).
- `run`: the time the test copy was made, in milliseconds since 1970, base 36: each Test Map makes a new run.
- `n`: the chunk, from 0. `PreloadGenEnd` writes a file whole, so each chunk is written once, never again: a chunk is
  closed after 5 ticks (10 s at the default 2 s tick) or 2,000 lines, whichever comes first, and the next one opened. At
  most 10,000 chunks a run; the recorder stops after that. What a game ending in the middle of a chunk had in it is lost.
- The reader takes the run whose chunk 0 is newest, then chunks 1, 2, … as long as each is there and is not older
  than chunk 0 by more than 2 s (a chunk left over from an earlier, longer game of the same test copy), at most 10,000
  chunks and 64 MB. Each file is read up to 8 MB.

The game writes each `Preload` string as a line `call Preload( "…" )` inside a JASS function (`PreloadFiles`, with
`PreloadStart()` before and `PreloadEnd( … )` after; this shape is what the game is generally known to write, it was
not seen on this machine). The reader takes only lines of exactly that form and passes over every other line.

## The trigger trace (version 2)

With the setting on, the test copy's script is changed in two ways (the project's script never is): every
`call TriggerAddAction(t, …)` / `call TriggerAddCondition(t, …)` of the map script (JASS; a `set x = TriggerAddAction(…)`
is left alone) or call of those natives (Lua, anonymous functions too; comment lines are skipped) becomes
`w3ps_trc_Action("<name>", t, …)` / `w3ps_trc_Cond("<name>", t, …)`, and the recorder gets the helpers. A helper puts a
condition of its own (counts a firing, returns true) and an action of its own (counts a pass) FIRST on the trigger the
first time it sees it, then adds the map's. GUI triggers and custom-script triggers are the same thing to it, in JASS and
Lua. At most 1,000 triggers are traced; later ones run as before.
`<name>`: the `gg_trg_<name>` the call names, else the `InitTrig_<name>` function it is in, else the function it adds
(`Trig_<name>_Actions`), else the enclosing function; characters other than `a-z0-9_` as `_`, at most 60. The trigger
editor's name matches it by `ident(name)` (the click on an entry: `w3.triggers.revealScriptName`).
The JASS helpers go before the script's first function (init functions call them); the unit recorder's too.

Folding: nothing is written when a trigger fires. Each tick (the recorder's interval) writes one `g` record per trigger
that fired since the last tick, with the time of its first firing, how often it fired and how often its actions ran
(its conditions passed). A trigger on a 0.01 s timer is one record per tick (`fires` ~200 at 2 s), never one per run. A
firing a game ends in the middle of a tick is lost, as the unit records of a chunk are. The view lists the first 500
entries and says how many are folded.

## Records (version 1; version 2 adds `g`)

One per `Preload` string, words separated by one space, all numbers decimal integers. Each line stays under 200
characters (the game cuts longer `Preload` strings); the longest is about 80.

| record | words | meaning |
|---|---|---|
| header | `w3ps <version> <key> <run> <n> <intervalMs> <t>` | each file's first record: format version (2; 1 is read too), the file's own key, run and chunk (a file whose header doesn't name itself is not this run's), the tick, the game time it was opened at |
| colours | `c <c0> <c1> … <c27>` | each player's colour (`GetHandleId(GetPlayerColor(Player(i)))`), player 0 first; once per file |
| position | `p <t> <unit> <owner> <type> <x> <y>` | at tick time `t`, a unit that is new, has moved 32 or more (x plus y) since its last record, or changed owner or type |
| trigger (v2) | `g <t> <name> <fires> <passes>` | the trigger `name` fired `fires` times since the last tick (`t` = the first one's time); its conditions passed and actions ran `passes` times (`passes` <= `fires`) |
| death | `d <t> <unit> <owner> <type> <killer> <x> <y>` | as the unit died; `killer` 0 when none is known |

- `t`: game time in milliseconds (a timer started when the map loads, `TimerGetElapsed`).
- `unit`, `killer`: the unit's handle id (`GetHandleId`), the recorder's number for it.
- `owner`: the player number from 0 (`GetPlayerId`). `type`: the unit type's integer (`'hfoo'` = 1751543663).
- `x`, `y`: map coordinates, cut to integers.

Version: the header's second word. The recorder writes 2. The reader takes 1 and 2: a version 1 file is unit records only
(a `g` line in it is not a record), a version 3 file isn't read.

Tracks: a unit's position and death records in time order; a death ends its track, and a position of the same unit
number with another type, or after its death, starts a new one (the game gives a number to a new unit once the old one
is gone). A unit that goes away without a death (removed, loaded into a transport) just ends where it was last
recorded. A unit standing still is recorded once.

## Limits kept, and what only a game can tell

- The JASS op limit: a tick enumerates each player's units (`GroupEnumUnitsOfPlayer`, natives) and hands them to
  threads of 64 units each (`ExecuteFunc("w3ps_rec_Batch")`), so 1,000 units take 16 threads, each far under the
  limit. Lua has no op limit; it walks the units in one go.
- Strings: JASS keeps every string it makes for the rest of the game; recording only units that moved keeps that small.
- Unproven without the game (the reader's model of the file shape is from what the game is known to write):
  where this build writes `CustomMapData`, the exact lines around the `Preload` calls, the string limit, that
  `GetHandleId` of a player colour is its index, and the op-limit behaviour with many units.
