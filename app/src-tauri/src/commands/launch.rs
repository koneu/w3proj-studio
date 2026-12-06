//! World Editor & game: opening a map in the World Editor and watching it, Test Map, external tools (JassHelper, git).

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, SystemTime};

#[cfg(unix)]
use backend::proton;
use backend::toolrun;
use backend::{err, CmdResult};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::{config_dir, settings};

#[derive(Default)]
pub(crate) struct Watches(Mutex<Vec<PathBuf>>);

/// The map file's length and last write; None while it isn't there (or can't be read).
fn snapshot(p: &Path) -> Option<(u64, SystemTime)> {
    std::fs::metadata(p).ok().and_then(|m| Some((m.len(), m.modified().ok()?)))
}

/// How often the save watcher looks at the map.
const SAVE_POLL: Duration = Duration::from_millis(500);

/// Tells when the World Editor has finished a save: the map's (length, last write) differs from the last finished one
/// and two looks in a row saw the same, with the file then opening (on Windows the editor holds it while it writes).
/// One change alone isn't a save: the editor may still be writing, and a sync would read half an archive.
struct SaveSettle {
    /// The map as of the last save reported (or the start).
    known: Option<(u64, SystemTime)>,
    /// A changed map seen at the previous look, waiting for a second look that sees it the same.
    seen: Option<(u64, SystemTime)>,
}

impl SaveSettle {
    fn new(start: Option<(u64, SystemTime)>) -> Self {
        SaveSettle { known: start, seen: None }
    }

    /// One look: `now` the map's snapshot, `opens` whether it opened. True when a save has finished.
    fn look(&mut self, now: Option<(u64, SystemTime)>, opens: bool) -> bool {
        if now.is_none() || now == self.known {
            // Gone (a save by rename between its steps), or back as it was: nothing to report.
            self.seen = None;
            return false;
        }
        if self.seen == now && opens {
            self.known = now;
            self.seen = None;
            return true;
        }
        self.seen = now;
        false
    }

    /// A change seen but not yet settled.
    fn pending(&self) -> bool {
        self.seen.is_some()
    }
}

/// Launches an executable with `-launch -loadfile <map>` and `extra` arguments. `-launch`
/// makes the Reforged binaries start directly instead of bouncing to the launcher.
fn launch(exe: &str, map: &str, extra: &[&str]) -> CmdResult<std::process::Child> {
    if !Path::new(exe).exists() {
        return Err(format!("not found: {exe} (check settings)"));
    }
    let args: Vec<String> = ["-launch", "-loadfile", map].iter().chain(extra).map(|s| s.to_string()).collect();
    program(exe, args)?
        .current_dir(Path::new(exe).parent().unwrap_or(Path::new(".")))
        .spawn()
        .map_err(err)
}

pub(crate) fn program(exe: &str, args: Vec<String>) -> CmdResult<Command> {
    backend::tools::program(exe, args)
}

/// The program that stands in for the World Editor's start when `W3PROJ_WE_LAUNCH` names one (`value`), only in a build
/// where `honoured` (test builds: `cfg!(debug_assertions)`); else None, and the editor starts as always. For app-smoke's
/// `worldEditorReal`: `app/scripts/we-launch.mjs` (through a wrapper) starts the real editor inside we-drive's sandbox
/// (own display, no network, the game's files read-only), which the app's own start can't (a slot's farm isn't in a
/// Steam prefix). A release build ignores the variable, so nobody can be talked into setting it to run something else.
fn we_launch_hook(value: Option<std::ffi::OsString>, honoured: bool) -> Option<PathBuf> {
    value.filter(|v| honoured && !v.is_empty()).map(PathBuf::from)
}

/// The World Editor's start: the hook with the arguments the editor would get (`-launch -loadfile <map>`, paths as on
/// this machine: the hook turns them into Wine's), else `launch`. Either way a child the caller waits on, so the
/// editor's end (the hook ends with it) ends the "● World Editor" mark.
fn launch_world_editor(exe: &str, map: &str, hook: Option<PathBuf>) -> CmdResult<std::process::Child> {
    match hook {
        Some(hook) => world_editor_hook_command(&hook, map).spawn().map_err(|e| format!("W3PROJ_WE_LAUNCH {}: {e}", hook.display())),
        None => launch(exe, map, &[]),
    }
}

/// The program whose prefix gets its idle Wine server ended after the World Editor exits (proton::end_idle_server_of):
/// the configured editor, unless the hook started it (elsewhere: the configured editor's prefix is the user's and
/// this run didn't use it).
#[cfg_attr(not(any(unix, test)), allow(dead_code))]
fn idle_server_exe_after_editor<'a>(exe: &'a str, hook: Option<&Path>) -> Option<&'a Path> {
    hook.is_none().then(|| Path::new(exe))
}

fn world_editor_hook_command(hook: &Path, map: &str) -> Command {
    let mut cmd = Command::new(hook);
    cmd.args(["-launch", "-loadfile", map]);
    cmd
}


/// Opens a map in the World Editor and watches it. Every time the editor
/// saves, `w3://map-saved` is emitted so the UI can sync the project.
/// Run in `blocking` by scoped::world_editor_open: on Linux the start through Proton looks through /proc and compares
/// graphics DLLs (proton.rs).
pub(crate) fn world_editor_start(app: AppHandle, exe: String, map: String, root: String) -> CmdResult<()> {
    let hook = we_launch_hook(std::env::var_os("W3PROJ_WE_LAUNCH"), cfg!(debug_assertions));
    // The hook (test builds) starts its own program, not `exe`.
    if hook.is_none() {
        configured_program(&app, &exe, Program::WorldEditor)?;
    }
    #[cfg(unix)]
    let hooked = hook.clone();
    let mut child = launch_world_editor(&exe, &map, hook)?;
    let map_path = PathBuf::from(&map);
    app.state::<Watches>().0.lock().unwrap().push(map_path.clone());
    std::thread::spawn(move || {
        let mut settle = SaveSettle::new(snapshot(&map_path));
        let look = |settle: &mut SaveSettle| {
            let now = snapshot(&map_path);
            let opens = now.is_some() && std::fs::File::open(&map_path).is_ok();
            if settle.look(now, opens) {
                let _ = app.emit("w3://map-saved", serde_json::json!({ "map": map, "root": root }));
            }
        };
        loop {
            std::thread::sleep(SAVE_POLL);
            let exited = !matches!(child.try_wait(), Ok(None));
            look(&mut settle);
            if exited {
                // A save the editor finished just before it closed is still reported once it has settled.
                for _ in 0..20 {
                    if !settle.pending() {
                        break;
                    }
                    std::thread::sleep(SAVE_POLL);
                    look(&mut settle);
                }
                let _ = app.emit("w3://world-editor-exited", serde_json::json!({ "map": map, "root": root }));
                let w = app.state::<Watches>();
                w.0.lock().unwrap().retain(|p| p != &map_path);
                // A Wine server with nothing but its services left in the prefix is ended, as after tool_run; not
                // after the hook, which ran the editor elsewhere.
                #[cfg(unix)]
                if let Some(exe) = idle_server_exe_after_editor(&exe, hooked.as_deref()) {
                    proton::end_idle_server_of(exe);
                }
                break;
            }
        }
    });
    Ok(())
}

/// Starts the game with the map as the World Editor's Test Map does (seen on 3.0.1): normal
/// difficulty, the "WorldEdit" test profile (not the player's own), a fixed random seed.
/// Unlike the World Editor, which Battle.net starts with its session, the game asks for a
/// login when this app wasn't started by Battle.net.
/// `args`: the Test Map options as flags (map-project/testmap.ts builds them from the settings); without them
/// the defaults above. Only the World Editor's Test Map flags are let through.
/// Run in `blocking` by scoped::game_test_map, as `world_editor_start`.
pub(crate) fn game_test_start(app: AppHandle, exe: String, map: String, args: Option<Vec<String>>) -> CmdResult<()> {
    let args = args.unwrap_or_else(|| ["-mapdiff", "1", "-testmapprofile", "WorldEdit", "-fixedseed", "1"].map(String::from).to_vec());
    check_test_map_args(&args)?;
    configured_program(&app, &exe, Program::Game)?;
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    // The game isn't waited on, but the Wine server it leaves in the prefix is ended after it (proton.rs).
    let child = launch(&exe, &map, &args)?;
    #[cfg(unix)]
    proton::end_idle_server_after(PathBuf::from(&exe), child);
    #[cfg(not(unix))]
    drop(child);
    Ok(())
}

/// The programs the backend starts from a path, each as the user's settings name it (settings.rs).
#[derive(Clone, Copy)]
pub(crate) enum Program {
    WorldEditor,
    Game,
    JassHelper,
}

/// Ok when `exe` is the program of this kind the user's own settings (settings.json, not a project's, not the page's
/// call) name: worldEditor.path, game.path or vjass.jassHelper, or its default in game.installDir. A program that isn't
/// there fails as `launch` says it, so the message points at the settings.
fn configured_program(app: &AppHandle, exe: &str, which: Program) -> CmdResult<()> {
    if !Path::new(exe).exists() {
        return Err(format!("not found: {exe} (check settings)"));
    }
    allowed_program(&settings::read(&config_dir(app)?), exe, which)
}

fn allowed_program(values: &serde_json::Map<String, Value>, exe: &str, which: Program) -> CmdResult<()> {
    let programs = settings::programs(values);
    let (allowed, what, key) = match which {
        Program::WorldEditor => (&programs.world_editor, "World Editor", "worldEditor.path"),
        Program::Game => (&programs.game, "game", "game.path"),
        Program::JassHelper => (&programs.jass_helper, "JassHelper", "vjass.jassHelper"),
    };
    if settings::same_program(Path::new(exe), allowed) {
        Ok(())
    } else {
        Err(format!("{exe} isn't the {what} your settings name ({key}, else in game.installDir): Studio starts no other program"))
    }
}

/// Whether `args` are Test Map flags the World Editor passes, each with a value it allows (a profile is any name
/// that doesn't look like a flag): nothing else reaches the game's command line.
fn check_test_map_args(args: &[String]) -> CmdResult<()> {
    let mut i = 0;
    while i < args.len() {
        let flag = args[i].as_str();
        let value = args.get(i + 1).map(String::as_str);
        let ok = match flag {
            "-nowfpause" => { i += 1; continue; }
            "-windowmode" => matches!(value, Some("windowed" | "windowedfullscreen" | "fullscreen")),
            "-hd" => matches!(value, Some("0" | "1" | "2")),
            "-teen" => matches!(value, Some("0" | "1")),
            "-mapdiff" => matches!(value, Some("0" | "1" | "2" | "3")),
            "-fixedseed" => matches!(value, Some("0" | "1")),
            "-testmapprofile" => value.is_some_and(|v| !v.is_empty() && !v.starts_with('-') && !v.contains('"')),
            _ => false,
        };
        if !ok {
            return Err(format!("Test Map: {flag} {} isn't a Test Map option the game takes", value.unwrap_or("")));
        }
        i += 2;
    }
    Ok(())
}

/// Runs an external program (e.g. a script compiler a language extension uses, like the game's
/// JassHelper) in `cwd` and waits for it to exit; no console window, output captured (backend::tools::run).
pub(crate) async fn tool_run(app: AppHandle, exe: String, args: Vec<String>, cwd: String, guard: Option<toolrun::Guard>) -> CmdResult<toolrun::ToolResult> {
    // git (Source Control) by its name, found on PATH, only its subcommands (backend::tools::check_git_args); else only
    // the JassHelper the settings name.
    if exe != "git" {
        configured_program(&app, &exe, Program::JassHelper)?;
    }
    tauri::async_runtime::spawn_blocking(move || backend::tools::run(&exe, args, &cwd, guard.as_ref())).await.map_err(err)?
}


/// A new empty folder in the system's temp folder, for one tool run's input and output files.
#[tauri::command]
pub(crate) fn tool_temp_dir() -> CmdResult<String> {
    backend::tools::temp_dir()
}

/// Removes a folder `tool_temp_dir` made, or one inside it, when its files aren't needed any more. Nothing else.
pub(crate) fn tool_temp_remove_checked(path: String) -> CmdResult<()> {
    backend::tools::temp_remove(&path)
}

#[tauri::command]
pub(crate) fn watched_maps(watches: State<Watches>) -> Vec<String> {
    watches
        .0
        .lock()
        .unwrap()
        .iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect()
}


#[cfg(test)]
mod save_settle_tests {
    use super::*;

    fn at(len: u64, secs: u64) -> Option<(u64, SystemTime)> {
        Some((len, SystemTime::UNIX_EPOCH + Duration::from_secs(secs)))
    }

    /// A save is reported once two looks in a row see the same changed map and it opens; a map still growing, gone
    /// between a rename's steps, held open by the editor, or back as it was isn't.
    #[test]
    fn a_save_is_reported_only_after_the_map_settles() {
        let mut s = SaveSettle::new(at(100, 1));
        assert!(!s.look(at(100, 1), true), "unchanged");
        assert!(!s.look(at(50, 2), true), "first sight of a change");
        assert!(!s.look(at(80, 3), true), "still growing");
        assert!(!s.look(at(120, 4), true), "still growing");
        assert!(s.look(at(120, 4), true), "the same twice: finished");
        assert!(!s.look(at(120, 4), true), "reported once");
        assert!(!s.pending());
        // Held by the editor (it doesn't open): waits until it does.
        assert!(!s.look(at(130, 5), false));
        assert!(!s.look(at(130, 5), false));
        assert!(s.pending());
        assert!(s.look(at(130, 5), true));
        // Gone between the steps of a save by rename, then back: two looks of the new file.
        assert!(!s.look(at(10, 6), true));
        assert!(!s.look(None, false));
        assert!(!s.look(at(140, 7), true));
        assert!(s.look(at(140, 7), true));
        // Changed and back to the last save's: nothing to report.
        assert!(!s.look(at(1, 8), true));
        assert!(!s.look(at(140, 7), true));
        assert!(!s.pending());
        // Control: the same length with a new write time is a change.
        assert!(!s.look(at(140, 9), true));
        assert!(s.look(at(140, 9), true));
    }
}

/// A Windows program on Linux starts through Proton in a way that ends with the program (see proton::command):
/// Test Map and Open in World Editor left a `proton run` and its steam.exe behind for as long as Battle.net ran.
#[cfg(all(test, not(windows)))]
mod program_tests {
    use super::program;

    #[test]
    fn a_windows_program_runs_through_proton_runinprefix_not_run() {
        let root = std::env::temp_dir().join(format!("w3proj-program-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let tool = root.join("compatibilitytools.d/GE");
        std::fs::create_dir_all(tool.join("files/share/fonts")).unwrap();
        std::fs::write(tool.join("proton"), "").unwrap();
        std::fs::write(root.join("steam.sh"), "").unwrap();
        let data = root.join("steamapps/compatdata/123");
        let bin = data.join("pfx/drive_c/Warcraft III/_retail_/x86_64");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(data.join("config_info"), format!("GE\n{}/files/share/fonts/\n", tool.display())).unwrap();
        let exe = bin.join("Warcraft III.exe");
        let cmd = program(&exe.to_string_lossy(), vec!["-launch".into(), "-loadfile".into(), "/m/a.w3x".into()]).unwrap();
        let args: Vec<String> = cmd.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        std::fs::remove_dir_all(&root).unwrap();
        assert_eq!(cmd.get_program(), tool.join("proton").as_os_str());
        assert_eq!(args[0], "runinprefix", "proton run's steam.exe waits for every program in the prefix, Battle.net too");
        assert_eq!(args[1..], [exe.to_string_lossy().into_owned(), "-launch".into(), "-loadfile".into(), r"Z:\m\a.w3x".into()]);
    }
}


#[cfg(test)]
mod we_launch_hook_tests {
    use super::{idle_server_exe_after_editor, launch_world_editor, we_launch_hook, world_editor_hook_command};
    use std::path::{Path, PathBuf};

    #[test]
    fn the_hook_is_honoured_only_when_set_in_a_test_build() {
        assert_eq!(we_launch_hook(Some("/t/we-launch.sh".into()), true), Some(PathBuf::from("/t/we-launch.sh")));
        // A release build ignores it, set or not.
        assert_eq!(we_launch_hook(Some("/t/we-launch.sh".into()), false), None);
        assert_eq!(we_launch_hook(None, true), None);
        assert_eq!(we_launch_hook(Some("".into()), true), None);
    }

    #[test]
    fn the_hook_gets_the_editors_arguments() {
        let cmd = world_editor_hook_command(std::path::Path::new("/t/we-launch.sh"), "/p/build/p.edit.w3x");
        assert_eq!(cmd.get_program(), "/t/we-launch.sh");
        let args: Vec<_> = cmd.get_args().collect();
        assert_eq!(args, ["-launch", "-loadfile", "/p/build/p.edit.w3x"]);
    }

    /// After the editor: the configured editor's prefix gets its idle server ended; after the hook it isn't touched, since
    /// the hook ran the editor elsewhere (we-drive's sandbox) and the configured editor's prefix is the user's.
    #[test]
    fn after_the_hook_the_configured_editors_prefix_is_left_alone() {
        let exe = "/s/steamapps/compatdata/1/pfx/drive_c/World Editor.exe";
        assert_eq!(idle_server_exe_after_editor(exe, None), Some(Path::new(exe)));
        assert_eq!(idle_server_exe_after_editor(exe, Some(Path::new("/t/we-launch.sh"))), None);
    }

    #[test]
    fn without_the_hook_the_configured_editor_is_started() {
        // The control: no hook, so the editor's own path is checked (and isn't there); with the hook it isn't looked at.
        let gone = std::env::temp_dir().join("w3proj-no-such-dir").join("World Editor.exe");
        let e = launch_world_editor(&gone.to_string_lossy(), "/m.w3x", None).unwrap_err();
        assert!(e.contains("not found"), "{e}");
        let e = launch_world_editor(&gone.to_string_lossy(), "/m.w3x", Some(gone.with_file_name("no-hook"))).unwrap_err();
        assert!(e.starts_with("W3PROJ_WE_LAUNCH"), "{e}");
    }

    /// The hook's child is the one the app waits on: its exit code comes through.
    #[cfg(unix)]
    #[test]
    fn the_hooks_exit_is_seen() {
        let dir = std::env::temp_dir().join(format!("w3proj-we-hook-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let hook = dir.join("hook.sh");
        std::fs::write(&hook, "#!/bin/sh\n[ \"$1 $2\" = \"-launch -loadfile\" ] && exit 7\nexit 1\n").unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
        // A script this test has just written can fail to start "Text file busy" (ETXTBSY) while another test's fork
        // is between fork and exec and still holds its write handle; that ends in microseconds: try again.
        let mut child = None;
        for _ in 0..100 {
            match launch_world_editor("/nowhere/World Editor.exe", "/m.w3x", Some(hook.clone())) {
                Err(e) if e.contains("Text file busy") => std::thread::sleep(std::time::Duration::from_millis(20)),
                r => {
                    child = Some(r.unwrap());
                    break;
                }
            }
        }
        let mut child = child.expect("the hook never started: Text file busy for 2 s");
        assert_eq!(child.wait().unwrap().code(), Some(7));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}

#[cfg(test)]
mod program_check_tests {
    use super::*;

    #[test]
    fn only_the_programs_the_settings_name_are_started() {
        let dir = std::env::temp_dir().join(format!("w3proj-program-check-{}", std::process::id()));
        let x86 = dir.join("game/_retail_/x86_64");
        std::fs::create_dir_all(x86.join("JassHelper")).unwrap();
        for f in ["World Editor.exe", "Warcraft III.exe", "JassHelper/jasshelper.exe"] {
            std::fs::write(x86.join(f), "").unwrap();
        }
        let other = dir.join("other.exe");
        std::fs::write(&other, "").unwrap();
        let s = |p: PathBuf| p.to_string_lossy().into_owned();
        let values: serde_json::Map<String, Value> = serde_json::from_value(serde_json::json!({ "game.installDir": s(dir.join("game")) })).unwrap();
        assert!(allowed_program(&values, &s(x86.join("World Editor.exe")), Program::WorldEditor).is_ok());
        assert!(allowed_program(&values, &s(x86.join("Warcraft III.exe")), Program::Game).is_ok());
        assert!(allowed_program(&values, &s(x86.join("JassHelper/jasshelper.exe")), Program::JassHelper).is_ok());
        let err = allowed_program(&values, &s(other.clone()), Program::Game).unwrap_err();
        assert!(err.contains("game.path"), "{err}");
        assert!(allowed_program(&values, &s(x86.join("Warcraft III.exe")), Program::WorldEditor).is_err(), "the game isn't the World Editor");
        assert!(allowed_program(&values, &s(other.clone()), Program::JassHelper).is_err());
        // Set in the settings, that program and no longer the default.
        let own: serde_json::Map<String, Value> = serde_json::from_value(serde_json::json!({ "game.installDir": s(dir.join("game")), "game.path": s(other.clone()) })).unwrap();
        assert!(allowed_program(&own, &s(other), Program::Game).is_ok());
        assert!(allowed_program(&own, &s(x86.join("Warcraft III.exe")), Program::Game).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod test_map_tests {
    use super::check_test_map_args;

    fn args(s: &[&str]) -> Vec<String> {
        s.iter().map(|a| a.to_string()).collect()
    }

    #[test]
    fn the_world_editors_flags_pass() {
        assert!(check_test_map_args(&args(&["-mapdiff", "1", "-testmapprofile", "WorldEdit", "-fixedseed", "1"])).is_ok());
        let all = ["-windowmode", "windowedfullscreen", "-hd", "2", "-teen", "0", "-nowfpause", "-mapdiff", "2", "-testmapprofile", "My Name"];
        assert!(check_test_map_args(&args(&all)).is_ok());
        assert!(check_test_map_args(&[]).is_ok());
    }

    #[test]
    fn anything_else_is_refused() {
        for bad in [
            &["-loadfile", "x.w3x"][..],
            &["-mapdiff", "9"],
            &["-hd", "3"],
            &["-windowmode", "maximized"],
            &["-testmapprofile", "-launch"],
            &["-testmapprofile"],
            &["-fixedseed"],
            &["-mapdiff", "1", "extra"],
        ] {
            assert!(check_test_map_args(&args(bad)).is_err(), "{bad:?}");
        }
    }
}
