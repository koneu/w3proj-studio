// One JassHelper run on a whole map script, in a new temp folder (tool_run, toolrun.rs).

import type { BackendCommand } from "../../extensions/api";
import type { JassHelperSwitches } from "../../lib/formats/mapextra";
import { joinPath } from "../../lib/paths";
import { reachingDirective, UntrustedDirectiveError } from "./directives";

/** What a run needs from the app: the backend, file access and a pause. */
export interface RunIo {
  invoke<T>(cmd: BackendCommand, args?: Record<string, unknown>): Promise<T>;
  writeText(path: string, text: string): Promise<void>;
  readText(path: string): Promise<string>;
  /** Whether the user trusts the folder the script comes from (Workspace Trust). Asked only for a script with a
   *  directive that reads files or starts programs; failing counts as no. */
  trusted(): Promise<boolean>;
  sleep?(ms: number): Promise<void>;
}
export interface ToolResult { code: number; stdout: string; stderr: string; killed?: string }
/** Its output, or what it wrote about its errors (logs/compileerrors.txt, and the script its failing step was reading). */
export type RunResult = { output: string } | { log: string; current: string | null; dir: string };

/** JassHelper's command line switches for a compile: the map's JassHelper switches (war3mapExtra.txt; none when the map
 *  doesn't turn JassHelper on) as the World Editor passes them, then the settings vjass.debug and vjass.optimize.
 *  Measured (docs/testing/saved-data-rules.md "Map preferences"; the game's jasshelper.exe, 2026-11-28): --debug keeps
 *  the `debug` lines and stops the inlining, --nooptimize stops the inlining, --nopreprocessor keeps the script's own
 *  formatting and still inlines. The editor's saves inline with its optimizer off and drop `debug` lines with debug mode
 *  on (Frostwolf Clan: EnableJassHelperDebug=true, none of its texts' 30 `debug` lines in the saved script): debug mode
 *  and the optimizer don't reach JassHelper. vJass off does, but not as --nopreprocessor: on a real map (smoketest_maps
 *  Firebrand Exarchate Race, 181 trigger files; tests/we-compare/jass-helper-real.json, 2026-12-05) the editor's save
 *  with vJass off is reformatted as JassHelper's preprocessor does and not inlined, the same with its optimizer on or
 *  off, which is --nooptimize; with vJass on it is inlined (36 calls), as Studio's compile without switches. */
export function jassHelperFlags(map: JassHelperSwitches | undefined, settings: { debug?: boolean; optimize?: boolean }): string[] {
  return [
    ...(settings.debug === true ? ["--debug"] : []),
    ...((map && !map.vjass) || settings.optimize === false ? ["--nooptimize"] : []),
  ];
}

/** How often a run that wrote no result at all is made. */
export const JASSHELPER_ATTEMPTS = 3;

/** One run at a time in this app: two JassHelpers at once (the map's script and Check with JassHelper) share a Wine
 *  prefix and the program's folder. */
let queue: Promise<unknown> = Promise.resolve();

/** Runs `exe` (jasshelper.exe) on `script` with the game's common.j and Blizzard.j. A run that exits 0 having written
 *  neither its output nor its errors did no work: seen through Proton when another JassHelper ran in the same prefix
 *  (another app or tester, 2026-11-14: an empty logs folder, or none, and exit code 0), where the map's script then
 *  "couldn't be regenerated ... os error 2". It is run again in a new folder after a short random pause, up to
 *  JASSHELPER_ATTEMPTS times, and then is an error that says so.
 *
 *  Every run goes through here (the map's script, Check with JassHelper, the live check, the AI tools, `w3proj rebuild`),
 *  so this is where a script that reads files or starts programs (directives.ts) is refused in a folder that isn't
 *  trusted: UntrustedDirectiveError, before anything is written or started. */
export function runJassHelper(io: RunIo, exe: string, script: string, commonJ: string, blizzardJ: string, flags: string[], idleMs: number): Promise<RunResult> {
  const run = queue.then(() => runQueued(io, exe, script, commonJ, blizzardJ, flags, idleMs));
  queue = run.catch(() => undefined);
  return run;
}

async function runQueued(io: RunIo, exe: string, script: string, commonJ: string, blizzardJ: string, flags: string[], idleMs: number): Promise<RunResult> {
  const directive = reachingDirective(script);
  if (directive && !(await io.trusted().catch(() => false))) throw new UntrustedDirectiveError(directive);
  const exists = (path: string) => io.invoke<boolean>("fs_exists", { path });
  const sleep = io.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  // A folder nobody needs any more (a result read, a run made again): its files are 3 copies of the game's scripts.
  const drop = (dir: string) => io.invoke("tool_temp_remove", { path: dir }).catch(() => undefined);
  /** The output is read, so its folder goes. A folder whose errors the result points to (`dir`) stays. */
  const done = async (dir: string): Promise<RunResult> => {
    const output = await io.readText(joinPath(dir, "output.j"));
    await drop(dir);
    return { output };
  };
  for (let attempt = 1; ; attempt++) {
    const dir = await io.invoke<string>("tool_temp_dir");
    await io.writeText(joinPath(dir, "common.j"), commonJ);
    await io.writeText(joinPath(dir, "Blizzard.j"), blizzardJ);
    await io.writeText(joinPath(dir, "input.j"), script);
    // Ended when it goes this long without progress, or doesn't exit once its result is written (JassHelper in Wine
    // has kept running after its work; toolrun.rs).
    const r = await io.invoke<ToolResult>("tool_run", {
      exe, args: ["--scriptonly", ...flags, "common.j", "Blizzard.j", "input.j", "output.j"], cwd: dir,
      guard: { idleMs, resultFiles: ["output.j", "logs/compileerrors.txt"] },
    });
    const errorsAt = joinPath(dir, "logs/compileerrors.txt"), outputAt = joinPath(dir, "output.j");
    if (r.killed) {
      // Ended before it exited: its files say how it went. Errors written: those. Its output alone: the result.
      if (await exists(errorsAt)) r.code = 1;
      else if (await exists(outputAt)) return await done(dir);
      // Hung having written nothing (Wine's desktop gone, proton.rs end_stale_desktops): once more.
      else if (attempt === 1) { await drop(dir); continue; }
      else throw new Error(`JassHelper didn't finish: ${r.killed}, and wrote no result (files in ${dir}). "vjass.timeout" sets the time.`);
    }
    if (r.code !== 0) {
      // JassHelper writes its errors (its own, or pjass's) to logs\compileerrors.txt.
      const log = await io.readText(errorsAt).catch(() => r.stdout || r.stderr || `exit code ${r.code}`);
      return { log, current: await io.readText(joinPath(dir, "logs/currentmapscript.j")).catch(() => null), dir };
    }
    if (await exists(outputAt)) return await done(dir);
    if (await exists(errorsAt)) {
      // Errors written with exit code 0: they are what it said.
      return { log: await io.readText(errorsAt), current: await io.readText(joinPath(dir, "logs/currentmapscript.j")).catch(() => null), dir };
    }
    if (attempt < JASSHELPER_ATTEMPTS) { await drop(dir); await sleep(500 + Math.random() * 1500); continue; }
    const said = (r.stderr || r.stdout).trim().split(/\r?\n/).slice(-3).join(" · ");
    throw new Error(`JassHelper exited without writing its output or its errors, ${attempt} times (files in ${dir})${said ? `: ${said}` : ""}`);
  }
}
