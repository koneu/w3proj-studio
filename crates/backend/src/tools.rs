//! External programs the app's code runs (`tool_run`, `tool_temp_dir`): a script compiler a language extension uses,
//! like the game's JassHelper, git. The app's commands and `w3proj rebuild`'s headless host answer them with this.

use std::path::Path;
use std::process::Command;
use std::time::SystemTime;

#[cfg(not(windows))]
use crate::proton;
use crate::{toolrun, CmdResult};

/// A program with its arguments. On Linux a Windows program (`.exe`) is started through Steam's Proton in
/// the Steam prefix it's in (proton.rs), and full paths among the arguments become Wine's `Z:\…`.
pub fn program(exe: &str, args: Vec<String>) -> CmdResult<Command> {
    #[cfg(not(windows))]
    if proton::is_windows_program(Path::new(exe)) {
        let p = proton::proton_for(Path::new(exe))?;
        #[cfg(target_os = "linux")]
        proton::end_stale_desktops(&p);
        let args: Vec<String> = args.iter().map(|a| proton::wine_path(a)).collect();
        return Ok(proton::command(&p, Path::new(exe), &args));
    }
    let mut cmd = Command::new(exe);
    cmd.args(args);
    Ok(cmd)
}

/// Runs an external program in `cwd` and waits for it to exit; no console window, output captured. What it leaves
/// running from its own folder is ended then (JassHelper's error window). With a `guard` it is also ended when it goes
/// too long without progress, or doesn't exit after writing its result (toolrun.rs). Blocks: call it off the main thread.
pub fn run(exe: &str, args: Vec<String>, cwd: &str, guard: Option<&toolrun::Guard>) -> CmdResult<toolrun::ToolResult> {
    let mut cmd = program(exe, args)?;
    cmd.current_dir(cwd);
    // No console to answer on: a remote that wants a password fails instead of hanging.
    if exe == "git" {
        cmd.env("GIT_TERMINAL_PROMPT", "0");
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    // A program given by its path (not one found on PATH, like git) has a folder its own programs come from.
    let own = Path::new(exe);
    let own = own.is_absolute().then_some(own);
    // A Windows program through Proton runs once at a time on this machine (toolrun::one_at_a_time).
    #[cfg(not(windows))]
    let _one = proton::is_windows_program(own.unwrap_or(Path::new(""))).then(|| toolrun::one_at_a_time(Path::new(exe), &std::env::temp_dir().join("w3proj-studio"))).flatten();
    let result = toolrun::run(cmd, exe, Path::new(cwd), own, guard);
    // Whether it ended by itself, by its guard, or with an error: a Wine server with nothing but its own services
    // left in the prefix is stopped (proton::end_idle_server; a prefix with the user's programs is left alone).
    #[cfg(unix)]
    if let Some(p) = own.filter(|o| proton::is_windows_program(o)).and_then(|o| proton::proton_for(o).ok()) {
        proton::end_idle_server(&p);
    }
    result
}

/// A new empty folder in the system's temp folder, for one tool run's input and output files.
pub fn temp_dir() -> CmdResult<String> {
    let stamp = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let dir = std::env::temp_dir().join("w3proj-studio").join(format!("tool-{stamp}"));
    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    Ok(dir.to_string_lossy().into_owned())
}
