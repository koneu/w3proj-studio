//! External programs the app's code runs (`tool_run`, `tool_temp_dir`): a script compiler a language extension uses,
//! like the game's JassHelper, git. The app's commands and `w3proj rebuild`'s headless host answer them with this.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::SystemTime;

#[cfg(not(windows))]
use crate::proton;
use crate::{toolrun, CmdResult};

/// Looks up the Proton prefix for `exe` once and returns its lock key: `compat_data` when `exe` lives inside a
/// Steam prefix (so all Windows programs in that prefix serialize on one lock), falling back to `exe` itself when
/// `proton_for` fails.
#[cfg(unix)]
fn proton_lock_for(exe: &Path) -> (Option<proton::Proton>, PathBuf) {
    let proton = proton::proton_for(exe).ok();
    let key = proton.as_ref().map_or_else(|| exe.to_path_buf(), |p| p.compat_data.clone());
    (proton, key)
}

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
    // A Windows program through Proton runs once at a time per Steam prefix on this machine (toolrun::one_at_a_time):
    // two programs in the same prefix share a wineserver and can collide (e.g. World Editor and JassHelper).
    #[cfg(unix)]
    let proton = proton::is_windows_program(Path::new(exe)).then(|| proton_lock_for(Path::new(exe)));
    #[cfg(unix)]
    let _one = proton.as_ref().and_then(|(_, key)| toolrun::one_at_a_time(key, &std::env::temp_dir().join("w3proj-studio")));
    let result = toolrun::run(cmd, exe, Path::new(cwd), own, guard);
    // Whether it ended by itself, by its guard, or with an error: a Wine server with nothing but its own services
    // left in the prefix is stopped (proton::end_idle_server; a prefix with the user's programs is left alone).
    #[cfg(unix)]
    if let Some((Some(p), _)) = proton.as_ref() {
        proton::end_idle_server(p);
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

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::mpsc;
    use std::time::Duration;

    static NEXT: AtomicUsize = AtomicUsize::new(0);

    fn steam_prefix(id: &str) -> (PathBuf, PathBuf) {
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!("w3proj-tools-lock-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let tool = root.join("compatibilitytools.d/Proton-GE");
        std::fs::create_dir_all(tool.join("files/share/fonts")).unwrap();
        std::fs::write(tool.join("proton"), "#!/bin/sh\n").unwrap();
        let data = root.join(format!("steamapps/compatdata/{id}"));
        let pfx = data.join("pfx");
        std::fs::create_dir_all(&pfx).unwrap();
        std::fs::write(data.join("config_info"), format!("GE-Proton\n{}/files/share/fonts/\n", tool.display())).unwrap();
        (root, pfx)
    }

    #[test]
    fn two_programs_in_the_same_steam_prefix_share_a_lock_and_different_prefixes_do_not() {
        let (root1, pfx1) = steam_prefix("1001");
        let (root2, pfx2) = steam_prefix("1002");
        let locks = root1.join("locks");

        let we = pfx1.join("drive_c/Program Files (x86)/Warcraft III/_retail_/x86_64/World Editor.exe");
        let jh = pfx1.join("drive_c/Program Files (x86)/Warcraft III/JassHelper/jasshelper.exe");
        let other_prefix = pfx2.join("drive_c/Program Files (x86)/Warcraft III/JassHelper/jasshelper.exe");

        let (p_we, k_we) = proton_lock_for(&we);
        let (p_jh, k_jh) = proton_lock_for(&jh);
        let (p_other, k_other) = proton_lock_for(&other_prefix);

        assert!(p_we.is_some() && p_jh.is_some() && p_other.is_some());
        assert_eq!(k_we, root1.join("steamapps/compatdata/1001"));
        assert_eq!(k_we, k_jh);
        assert_eq!(toolrun::lock_path(&k_we, &locks), toolrun::lock_path(&k_jh, &locks));
        assert_ne!(k_we, k_other);
        assert_ne!(toolrun::lock_path(&k_we, &locks), toolrun::lock_path(&k_other, &locks));

        // Locking `we` holds off `jh` in the same prefix, while `other_prefix` proceeds immediately.
        let first = toolrun::one_at_a_time(&k_we, &locks).expect("first prefix lock");
        assert!(toolrun::one_at_a_time(&k_other, &locks).is_some(), "different prefix should not block");

        let (tx, rx) = mpsc::channel();
        let locks_clone = locks.clone();
        let k_jh_clone = k_jh.clone();
        let waiter = std::thread::spawn(move || {
            let g = toolrun::one_at_a_time(&k_jh_clone, &locks_clone);
            tx.send(g.is_some()).unwrap();
        });
        assert!(rx.recv_timeout(Duration::from_millis(80)).is_err(), "second program in same prefix should wait");
        drop(first);
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)), Ok(true), "second program acquires lock after first drops");
        waiter.join().unwrap();

        // Fallback outside any Steam prefix: per program path.
        let (p_none_a, k_none_a) = proton_lock_for(Path::new("/outside/prefix/a.exe"));
        let (p_none_b, k_none_b) = proton_lock_for(Path::new("/outside/prefix/b.exe"));
        assert!(p_none_a.is_none() && p_none_b.is_none());
        assert_eq!(k_none_a, Path::new("/outside/prefix/a.exe"));
        assert_ne!(toolrun::lock_path(&k_none_a, &locks), toolrun::lock_path(&k_none_b, &locks));

        let _ = std::fs::remove_dir_all(&root1);
        let _ = std::fs::remove_dir_all(&root2);
    }
}
