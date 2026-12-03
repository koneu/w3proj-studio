//! External programs the app's code runs (`tool_run`, `tool_temp_dir`): a script compiler a language extension uses,
//! like the game's JassHelper, git. The app's commands and `w3proj rebuild`'s headless host answer them with this.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::SystemTime;

#[cfg(not(windows))]
use crate::proton;
use crate::{toolrun, CmdResult};

/// Resolves a relative `exe` against `cwd` when it exists there, or against the process's cwd when it carries path
/// separators; bare program names (`"git"`) stay as given so `Command` searches `PATH`.
fn resolve_exe(exe: &str, cwd: &Path) -> PathBuf {
    let p = Path::new(exe);
    if p.is_absolute() {
        return p.to_path_buf();
    }
    let in_cwd = cwd.join(p);
    if in_cwd.exists() {
        return std::path::absolute(&in_cwd).unwrap_or(in_cwd);
    }
    if exe.contains('/') || exe.contains('\\') {
        return std::path::absolute(p).unwrap_or_else(|_| p.to_path_buf());
    }
    p.to_path_buf()
}

/// Looks up the Proton prefix for `exe` once and returns its canonicalized `compat_data` lock key (so symlinks like
/// `~/.steam/steam -> ~/.local/share/Steam` and all Windows programs in that prefix share one lock).
#[cfg(unix)]
fn proton_lock_for(exe: &Path) -> Result<(proton::Proton, PathBuf), String> {
    let proton = proton::proton_for(exe)?;
    let key = std::fs::canonicalize(&proton.compat_data).unwrap_or_else(|_| proton.compat_data.clone());
    Ok((proton, key))
}

/// `translate`: how an argument reaches the Windows program (proton::wine_path, proton::wine_arg).
#[cfg(not(windows))]
fn proton_command(p: &proton::Proton, exe: &Path, args: &[String], translate: fn(&str) -> String) -> Command {
    #[cfg(target_os = "linux")]
    proton::end_stale_desktops(p);
    let args: Vec<String> = args.iter().map(|a| translate(a)).collect();
    proton::command(p, exe, &args)
}

/// A program with its arguments. On Linux a Windows program (`.exe`) is started through Steam's Proton in
/// the Steam prefix it's in (proton.rs), and full paths among the arguments become Wine's `Z:\…` (the app's own
/// starts of the game and the World Editor: their only `/…` argument is the map).
pub fn program(exe: &str, args: Vec<String>) -> CmdResult<Command> {
    #[cfg(not(windows))]
    if proton::is_windows_program(Path::new(exe)) {
        let p = proton::proton_for(Path::new(exe))?;
        return Ok(proton_command(&p, Path::new(exe), &args, proton::wine_path));
    }
    let mut cmd = Command::new(exe);
    cmd.args(args);
    Ok(cmd)
}

/// Runs an external program in `cwd` and waits for it to exit; no console window, output captured. What it leaves
/// running from its own folder is ended then (JassHelper's error window). With a `guard` it is also ended when it goes
/// too long without progress, or doesn't exit after writing its result (toolrun.rs). Blocks: call it off the main thread.
pub fn run(exe: &str, args: Vec<String>, cwd: &str, guard: Option<&toolrun::Guard>) -> CmdResult<toolrun::ToolResult> {
    let cwd_path = Path::new(cwd);
    let resolved = resolve_exe(exe, cwd_path);
    // A Windows program through Proton runs once at a time per Steam prefix on this machine (toolrun::one_at_a_time):
    // two programs in the same prefix share a wineserver and can collide (e.g. World Editor and JassHelper). Acquire the
    // lock before `end_stale_desktops` and building the command, and look up `proton_for` once.
    #[cfg(unix)]
    let (proton, _one, mut cmd) = if proton::is_windows_program(&resolved) {
        let (p, key) = proton_lock_for(&resolved)?;
        let lock = w3proj::studio_temp().ok().and_then(|folder| toolrun::one_at_a_time(&key, &folder));
        // Any tool's arguments: only paths here become Wine's, a Windows flag like `/c` stays (proton::wine_arg).
        let cmd = proton_command(&p, &resolved, &args, proton::wine_arg);
        (Some(p), lock, cmd)
    } else {
        let mut cmd = Command::new(&resolved);
        cmd.args(args);
        (None, None, cmd)
    };
    #[cfg(not(unix))]
    let mut cmd = program(&resolved.to_string_lossy(), args)?;
    cmd.current_dir(cwd_path);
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
    let own = resolved.is_absolute().then_some(resolved.as_path());
    let result = toolrun::run(cmd, exe, cwd_path, own, guard);
    // Whether it ended by itself, by its guard, or with an error: a Wine server with nothing but its own services
    // left in the prefix is stopped (proton::end_idle_server; a prefix with the user's programs is left alone).
    #[cfg(unix)]
    if let Some(ref p) = proton {
        proton::end_idle_server(p);
    }
    result
}

/// A new empty folder in the system's temp folder, for one tool run's input and output files.
pub fn temp_dir() -> CmdResult<String> {
    let stamp = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let dir = w3proj::studio_temp().map_err(|e| e.to_string())?.join(format!("tool-{stamp}"));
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

    #[test]
    fn a_tools_temp_folder_is_in_one_only_this_user_can_open() {
        use std::os::unix::fs::PermissionsExt;
        let dir = PathBuf::from(temp_dir().unwrap());
        let parent = dir.parent().unwrap();
        assert_eq!(std::fs::metadata(parent).unwrap().permissions().mode() & 0o077, 0, "{}", parent.display());
        std::fs::remove_dir(&dir).unwrap();
    }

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

        let (p_we, k_we) = proton_lock_for(&we).unwrap();
        let (p_jh, k_jh) = proton_lock_for(&jh).unwrap();
        let (p_other, k_other) = proton_lock_for(&other_prefix).unwrap();

        assert_eq!(p_we.app_id, "1001");
        assert_eq!(p_jh.app_id, "1001");
        assert_eq!(p_other.app_id, "1002");
        assert_eq!(k_we, std::fs::canonicalize(root1.join("steamapps/compatdata/1001")).unwrap());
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

        // A symlinked Steam prefix path resolves to the exact same lock file as the real path.
        let sym_root = std::env::temp_dir().join(format!("w3proj-tools-sym-{}", std::process::id()));
        let _ = std::fs::remove_file(&sym_root);
        std::os::unix::fs::symlink(&root1, &sym_root).unwrap();
        let sym_jh = sym_root.join("steamapps/compatdata/1001/pfx/drive_c/Program Files (x86)/Warcraft III/JassHelper/jasshelper.exe");
        let (_, k_sym) = proton_lock_for(&sym_jh).unwrap();
        assert_eq!(k_sym, k_we);
        assert_eq!(toolrun::lock_path(&k_sym, &locks), toolrun::lock_path(&k_we, &locks));
        let _ = std::fs::remove_file(&sym_root);

        // Relative exe inside cwd or with path separators resolves to an absolute path, while bare names stay relative.
        std::fs::create_dir_all(jh.parent().unwrap()).unwrap();
        std::fs::write(&jh, "").unwrap();
        let rel_jh = resolve_exe("drive_c/Program Files (x86)/Warcraft III/JassHelper/jasshelper.exe", &pfx1);
        assert!(rel_jh.is_absolute());
        assert_eq!(proton_lock_for(&rel_jh).unwrap().1, k_we);
        assert!(resolve_exe("sub/missing.exe", &pfx1).is_absolute());
        assert_eq!(resolve_exe("git", &pfx1), Path::new("git"));

        // Outside any Steam prefix: proton_lock_for returns Err.
        assert!(proton_lock_for(Path::new("/outside/prefix/a.exe")).is_err());

        let _ = std::fs::remove_dir_all(&root1);
        let _ = std::fs::remove_dir_all(&root2);
    }
}
