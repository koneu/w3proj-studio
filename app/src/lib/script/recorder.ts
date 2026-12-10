// Test Map's unit recorder (setting testMap.recordUnits): a few functions added to the TEST COPY's map script only
// (map-project's Test Map packs it with the backend's project_pack `script`, never into the project, a normal pack or a
// release). Every `recordIntervalMs` it writes where each unit is (when it is new or has moved), and it writes each
// death as it happens, through the Preload natives into the game's CustomMapData/w3proj-studio/ folder: the only file
// output a map has. The format is docs/formats/test-recording.md; lib/recording.ts reads it back.
//
// It only reads the game: no unit, selection or player is changed. Everything it adds is named w3ps_rec_… (JASS) or
// local to one block (Lua). Limits it keeps: each Preload string well under ~200 characters (the game cuts longer
// ones); a file is written whole by each PreloadGenEnd, so each chunk file is written once and never again; the JASS
// op limit, so a tick handles 64 units per thread (ExecuteFunc) and a 1,000-unit map needs 16 threads, none near it.

import { CHUNK_LINES, MAX_CHUNKS, RECORDING_FOLDER, RECORDING_VERSION } from "../recording";

export interface RecorderOptions {
  /** recording.ts recordingKey: the map's part of the file names. Only a-z, 0-9 and _. */
  key: string;
  /** recording.ts recordingRun: this test copy's run id. Only a-z and 0-9. */
  run: string;
  /** The tick in milliseconds (setting testMap.recordInterval, in seconds there). */
  intervalMs: number;
}

/** Units a unit must move (in x plus y) since its last record to get another. */
export const MOVED = 32;
/** Units one thread of a JASS tick looks at. */
export const BATCH = 64;
/** Ticks per chunk file: the most a game that ends loses is these ticks' records. */
export const CHUNK_TICKS = 5;

/** The interval the setting asks for, as the recorder takes it: 0.5 s to 60 s, else 2 s. */
export function recordIntervalMs(seconds: unknown): number {
  const s = typeof seconds === "number" && Number.isFinite(seconds) ? seconds : 2;
  return Math.round(Math.min(60, Math.max(0.5, s)) * 1000);
}

function check(o: RecorderOptions) {
  if (!/^[a-z0-9_]{1,40}$/.test(o.key)) throw new Error(`the recorder's map key "${o.key}" isn't a-z, 0-9 and _ only`);
  if (!/^[a-z0-9]{1,12}$/.test(o.run)) throw new Error(`the recorder's run id "${o.run}" isn't a-z and 0-9 only`);
  if (!Number.isInteger(o.intervalMs) || o.intervalMs < 100 || o.intervalMs > 3_600_000) throw new Error(`the recorder's interval ${o.intervalMs} ms is out of range`);
}

/** The game's path of a chunk file, as a JASS or Lua string's text before its number: the folder's `\` written as
 *  `\\` (both languages read that as one). */
const prefix = (o: RecorderOptions) => `${RECORDING_FOLDER}\\\\${o.key}-${o.run}-`;
const seconds = (ms: number) => (ms / 1000).toFixed(3);

/** The JASS recorder: its globals (for inside the map's globals block), its functions (before main) and the call that
 *  starts it (main's first statement). */
export function jassRecorder(o: RecorderOptions): { globals: string[]; functions: string[]; init: string } {
  check(o);
  const globals = [
    "    // W3Proj Studio's Test Map recorder (setting testMap.recordUnits): only in the test copy, never in a release.",
    "    hashtable w3ps_rec_seen = null",
    "    group w3ps_rec_group = null",
    "    timer w3ps_rec_tick = null",
    "    timer w3ps_rec_clock = null",
    "    trigger w3ps_rec_deaths = null",
    "    integer w3ps_rec_chunk = 0",
    "    integer w3ps_rec_ticks = 0",
    "    integer w3ps_rec_lines = 0",
    "    integer w3ps_rec_now = 0",
  ];
  const functions = `
// W3Proj Studio's Test Map recorder: unit positions and deaths into CustomMapData\\${RECORDING_FOLDER} (docs/formats/test-recording.md).
function w3ps_rec_Now takes nothing returns integer
    return R2I(TimerGetElapsed(w3ps_rec_clock) * 1000.0)
endfunction

function w3ps_rec_Open takes nothing returns nothing
    local integer i = 0
    local string s = "c"
    call PreloadGenClear()
    call PreloadGenStart()
    call Preload("w3ps ${RECORDING_VERSION} ${o.key} ${o.run} " + I2S(w3ps_rec_chunk) + " ${o.intervalMs} " + I2S(w3ps_rec_Now()))
    loop
        exitwhen i >= bj_MAX_PLAYER_SLOTS
        set s = s + " " + I2S(GetHandleId(GetPlayerColor(Player(i))))
        set i = i + 1
    endloop
    call Preload(s)
    set w3ps_rec_lines = 2
endfunction

function w3ps_rec_Close takes nothing returns nothing
    call PreloadGenEnd("${prefix(o)}" + I2S(w3ps_rec_chunk) + ".txt")
    set w3ps_rec_chunk = w3ps_rec_chunk + 1
    set w3ps_rec_ticks = 0
    call w3ps_rec_Open()
endfunction

function w3ps_rec_Line takes string s returns nothing
    if w3ps_rec_chunk >= ${MAX_CHUNKS} then
        return
    endif
    call Preload(s)
    set w3ps_rec_lines = w3ps_rec_lines + 1
    if w3ps_rec_lines >= ${CHUNK_LINES} then
        call w3ps_rec_Close()
    endif
endfunction

function w3ps_rec_Batch takes nothing returns nothing
    local integer n = 0
    local unit u = null
    local integer id = 0
    local integer x = 0
    local integer y = 0
    local integer p = 0
    local integer t = 0
    local integer d = 0
    loop
        set u = FirstOfGroup(w3ps_rec_group)
        exitwhen u == null or n >= ${BATCH}
        call GroupRemoveUnit(w3ps_rec_group, u)
        set n = n + 1
        set t = GetUnitTypeId(u)
        if t != 0 and not IsUnitType(u, UNIT_TYPE_DEAD) then
            set id = GetHandleId(u)
            set x = R2I(GetUnitX(u))
            set y = R2I(GetUnitY(u))
            set p = GetPlayerId(GetOwningPlayer(u))
            set d = x - LoadInteger(w3ps_rec_seen, id, 0)
            if d < 0 then
                set d = -d
            endif
            if y > LoadInteger(w3ps_rec_seen, id, 1) then
                set d = d + y - LoadInteger(w3ps_rec_seen, id, 1)
            else
                set d = d + LoadInteger(w3ps_rec_seen, id, 1) - y
            endif
            if not HaveSavedInteger(w3ps_rec_seen, id, 0) or d >= ${MOVED} or p != LoadInteger(w3ps_rec_seen, id, 2) or t != LoadInteger(w3ps_rec_seen, id, 3) then
                call SaveInteger(w3ps_rec_seen, id, 0, x)
                call SaveInteger(w3ps_rec_seen, id, 1, y)
                call SaveInteger(w3ps_rec_seen, id, 2, p)
                call SaveInteger(w3ps_rec_seen, id, 3, t)
                call w3ps_rec_Line("p " + I2S(w3ps_rec_now) + " " + I2S(id) + " " + I2S(p) + " " + I2S(t) + " " + I2S(x) + " " + I2S(y))
            endif
        endif
    endloop
    set u = null
endfunction

function w3ps_rec_Tick takes nothing returns nothing
    local integer i = 0
    if w3ps_rec_chunk >= ${MAX_CHUNKS} then
        call PauseTimer(w3ps_rec_tick)
        call DisableTrigger(w3ps_rec_deaths)
        return
    endif
    set w3ps_rec_now = w3ps_rec_Now()
    loop
        exitwhen i >= bj_MAX_PLAYER_SLOTS
        call GroupEnumUnitsOfPlayer(w3ps_rec_group, Player(i), null)
        loop
            exitwhen FirstOfGroup(w3ps_rec_group) == null
            call ExecuteFunc("w3ps_rec_Batch")
        endloop
        call GroupClear(w3ps_rec_group)
        set i = i + 1
    endloop
    set w3ps_rec_ticks = w3ps_rec_ticks + 1
    if w3ps_rec_ticks >= ${CHUNK_TICKS} then
        call w3ps_rec_Close()
    endif
endfunction

function w3ps_rec_Death takes nothing returns nothing
    local unit v = GetTriggerUnit()
    local unit k = GetKillingUnit()
    local integer kid = 0
    if k != null then
        set kid = GetHandleId(k)
    endif
    call FlushChildHashtable(w3ps_rec_seen, GetHandleId(v))
    call w3ps_rec_Line("d " + I2S(w3ps_rec_Now()) + " " + I2S(GetHandleId(v)) + " " + I2S(GetPlayerId(GetOwningPlayer(v))) + " " + I2S(GetUnitTypeId(v)) + " " + I2S(kid) + " " + I2S(R2I(GetUnitX(v))) + " " + I2S(R2I(GetUnitY(v))))
    set v = null
    set k = null
endfunction

function w3ps_rec_Init takes nothing returns nothing
    local integer i = 0
    set w3ps_rec_seen = InitHashtable()
    set w3ps_rec_group = CreateGroup()
    set w3ps_rec_clock = CreateTimer()
    set w3ps_rec_tick = CreateTimer()
    set w3ps_rec_deaths = CreateTrigger()
    call TimerStart(w3ps_rec_clock, 1000000.0, false, null)
    loop
        exitwhen i >= bj_MAX_PLAYER_SLOTS
        call TriggerRegisterPlayerUnitEvent(w3ps_rec_deaths, Player(i), EVENT_PLAYER_UNIT_DEATH, null)
        set i = i + 1
    endloop
    call TriggerAddAction(w3ps_rec_deaths, function w3ps_rec_Death)
    call w3ps_rec_Open()
    call TimerStart(w3ps_rec_tick, ${seconds(o.intervalMs)}, true, function w3ps_rec_Tick)
endfunction
`.split("\n").slice(1);
  return { globals, functions, init: "    call w3ps_rec_Init()" };
}

/** The Lua recorder: a block appended to the script that keeps everything local, defines w3ps_rec_init and has the
 *  map's main call it once main is done. Lua has no op limit to spread the work for. */
export function luaRecorder(o: RecorderOptions): string {
  check(o);
  return `
-- W3Proj Studio's Test Map recorder (setting testMap.recordUnits): only in the test copy, never in a release.
-- Unit positions and deaths into CustomMapData\\${RECORDING_FOLDER} (docs/formats/test-recording.md).
do
  local seen = {}
  local group, tick, clock, deaths
  local chunk, ticks, lines, now = 0, 0, 0, 0
  local function ms()
    return math.floor(TimerGetElapsed(clock) * 1000)
  end
  local function open()
    PreloadGenClear()
    PreloadGenStart()
    Preload("w3ps ${RECORDING_VERSION} ${o.key} ${o.run} " .. chunk .. " ${o.intervalMs} " .. ms())
    local c = { "c" }
    for i = 0, bj_MAX_PLAYER_SLOTS - 1 do
      c[#c + 1] = tostring(GetHandleId(GetPlayerColor(Player(i))))
    end
    Preload(table.concat(c, " "))
    lines = 2
  end
  local function close()
    PreloadGenEnd("${prefix(o)}" .. chunk .. ".txt")
    chunk = chunk + 1
    ticks = 0
    open()
  end
  local function line(s)
    if chunk >= ${MAX_CHUNKS} then return end
    Preload(s)
    lines = lines + 1
    if lines >= ${CHUNK_LINES} then close() end
  end
  local function look(u)
    local t = GetUnitTypeId(u)
    if t == 0 or IsUnitType(u, UNIT_TYPE_DEAD) then return end
    local id = GetHandleId(u)
    local x, y = math.floor(GetUnitX(u)), math.floor(GetUnitY(u))
    local p = GetPlayerId(GetOwningPlayer(u))
    local last = seen[id]
    if last and last[3] == p and last[4] == t and math.abs(x - last[1]) + math.abs(y - last[2]) < ${MOVED} then return end
    seen[id] = { x, y, p, t }
    line("p " .. now .. " " .. id .. " " .. p .. " " .. t .. " " .. x .. " " .. y)
  end
  local function onTick()
    if chunk >= ${MAX_CHUNKS} then
      PauseTimer(tick)
      DisableTrigger(deaths)
      return
    end
    now = ms()
    for i = 0, bj_MAX_PLAYER_SLOTS - 1 do
      GroupEnumUnitsOfPlayer(group, Player(i), nil)
      local u = FirstOfGroup(group)
      while u ~= nil do
        GroupRemoveUnit(group, u)
        look(u)
        u = FirstOfGroup(group)
      end
      GroupClear(group)
    end
    ticks = ticks + 1
    if ticks >= ${CHUNK_TICKS} then close() end
  end
  local function onDeath()
    local v, k = GetTriggerUnit(), GetKillingUnit()
    local id = GetHandleId(v)
    seen[id] = nil
    line("d " .. ms() .. " " .. id .. " " .. GetPlayerId(GetOwningPlayer(v)) .. " " .. GetUnitTypeId(v) .. " " .. (k and GetHandleId(k) or 0) .. " " .. math.floor(GetUnitX(v)) .. " " .. math.floor(GetUnitY(v)))
  end
  function w3ps_rec_init()
    group = CreateGroup()
    clock = CreateTimer()
    tick = CreateTimer()
    deaths = CreateTrigger()
    TimerStart(clock, 1000000.0, false, nil)
    for i = 0, bj_MAX_PLAYER_SLOTS - 1 do
      TriggerRegisterPlayerUnitEvent(deaths, Player(i), EVENT_PLAYER_UNIT_DEATH, nil)
    end
    TriggerAddAction(deaths, onDeath)
    open()
    TimerStart(tick, ${seconds(o.intervalMs)}, true, onTick)
  end
  local w3ps_rec_main = main
  function main()
    w3ps_rec_main()
    w3ps_rec_init()
  end
end
`;
}

const MAIN = /^[ \t]*function[ \t]+main[ \t]+takes[ \t]+nothing[ \t]+returns[ \t]+nothing[ \t]*(?:\/\/.*)?$/;
const GLOBALS = /^[ \t]*globals[ \t]*(?:\/\/.*)?$/;
const FUNCTION = /^[ \t]*(?:constant[ \t]+)?function[ \t]/;
const SKIP_IN_MAIN = /^[ \t]*(?:local[ \t].*|\/\/.*)?$/;

/** The map script `name` (war3map.j or war3map.lua) with the recorder in it. JASS: its globals right after the
 *  script's `globals` line (a globals block of its own before the first function when there is none), its functions
 *  before `function main`, and the call to start it as main's first statement after its locals. Lua: appended. A JASS
 *  script without a main, or one that already holds a recorder, is refused. */
export function withRecorder(name: string, script: string, o: RecorderOptions): string {
  if (script.includes("w3ps_rec_")) throw new Error(`${name} already holds names of the recorder (w3ps_rec_)`);
  const nl = script.includes("\r\n") ? "\r\n" : "\n";
  if (/\.lua$/i.test(name)) return script + (script.endsWith("\n") || script === "" ? "" : nl) + luaRecorder(o).split("\n").slice(1).join(nl);
  if (!/\.j$/i.test(name)) throw new Error(`${name} isn't a map script`);
  const rec = jassRecorder(o);
  const lines = script.split(/\r?\n/);
  const main = lines.findIndex((l) => MAIN.test(l));
  if (main < 0) throw new Error(`${name} has no "function main takes nothing returns nothing" to start the recorder from`);
  let call = main + 1;
  while (call < lines.length && SKIP_IN_MAIN.test(lines[call])) call++;
  const firstFunction = lines.findIndex((l) => FUNCTION.test(l));
  const globals = lines.findIndex((l, i) => GLOBALS.test(l) && i < firstFunction);
  const out = [...lines];
  // From the bottom up, so the earlier places keep their numbers.
  out.splice(call, 0, rec.init);
  out.splice(main, 0, ...rec.functions);
  if (globals >= 0) out.splice(globals + 1, 0, ...rec.globals);
  else out.splice(firstFunction, 0, "globals", ...rec.globals, "endglobals", "");
  return out.join(nl);
}
