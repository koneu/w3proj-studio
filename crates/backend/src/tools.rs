//! External programs the app's code runs (`tool_run`, `tool_temp_dir`): a script compiler a language extension uses,
//! like the game's JassHelper, git. The app's commands and `w3proj rebuild`'s headless host answer them with this.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::SystemTime;

#[cfg(not(windows))]
use crate::proton;
use crate::{toolrun, CmdResult};

/// A relative `exe` with path separators against the process's cwd (as the caller checked it); never against the
/// folder the tool runs in, which is a project's and may hold a program of the same name. Bare names stay as given.
fn resolve_exe(exe: &str) -> PathBuf {
    let p = Path::new(exe);
    if p.is_absolute() {
        return p.to_path_buf();
    }
    if exe.contains('/') || exe.contains('\\') {
        return std::path::absolute(p).unwrap_or_else(|_| p.to_path_buf());
    }
    p.to_path_buf()
}

// ---------------------------------------------------------------- git

/// git's subcommands Studio runs through `tool_run` (Source Control: app/src/builtin/source-control). Nothing else is
/// started as git.
pub const GIT_SUBCOMMANDS: &[&str] = &[
    "add", "branch", "checkout", "commit", "diff", "for-each-ref", "init", "log", "ls-files", "merge", "pull", "push", "remote", "reset",
    "restore", "rev-list", "rev-parse", "revert", "rm", "show", "switch",
];

/// Options that make git start another program or write a file Studio didn't name, refused anywhere before `--` or
/// `--end-of-options` (a commit message is a value: `-m` takes the next argument whatever it says, so it's skipped).
const GIT_REFUSED: &[&str] = &[
    "--upload-pack", "--receive-pack", "--exec", "--output", "--ext-diff", "--textconv", "--template", "--config", "--config-env",
    "--exec-path", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--recurse-submodules",
];

/// What git always runs with: nothing a repository's own config names is started on a status or a commit (a
/// downloaded `.git/config` can name a program as core.fsmonitor, which `git status` runs; hooks run on commit and
/// merge), and no `ext::` remote runs a command. A folder that can't be one stands for "no hooks". `hooks_off: false`
/// for a lookup that runs no hook but must see the repository's own hooks folder (the merge hook's install).
pub fn git_safety(hooks_off: bool) -> Vec<String> {
    let no_hooks = if cfg!(windows) { "NUL" } else { "/dev/null" };
    let mut settings = vec!["core.fsmonitor=false".to_string(), "protocol.ext.allow=never".to_string()];
    if hooks_off {
        settings.push(format!("core.hooksPath={no_hooks}"));
    }
    settings.into_iter().flat_map(|c| ["-c".to_string(), c]).collect()
}

/// Ok for git arguments Studio's Source Control sends: a subcommand of [`GIT_SUBCOMMANDS`] first (no option before it:
/// `-c`, `-C`, `--exec-path`, `--config-env` … would change what git runs), none of [`GIT_REFUSED`] after it.
pub fn check_git_args(args: &[String]) -> CmdResult<()> {
    let Some(sub) = args.first() else { return Err("git: no subcommand".into()) };
    if !GIT_SUBCOMMANDS.contains(&sub.as_str()) {
        return Err(format!("git {sub}: Studio runs no such git command"));
    }
    let mut rest = args[1..].iter();
    while let Some(a) = rest.next() {
        if a == "--" || a == "--end-of-options" {
            break;
        }
        // `-m <message>`: the message is git's to take, not an option.
        if a == "-m" {
            rest.next();
            continue;
        }
        // git takes a long option by any unambiguous start of its name (`--out=` for `--output=`).
        let name = a.split('=').next().unwrap_or_default();
        if name.len() > 2 && name.starts_with("--") && GIT_REFUSED.iter().any(|r| r.starts_with(name)) {
            return Err(format!("git {sub} {a}: Studio doesn't pass this option to git"));
        }
    }
    Ok(())
}

/// The first `name` in the folders of `path` (the PATH variable's value) that are full paths: a relative entry (`.`,
/// empty) would find a program in the project the command runs in.
fn on_path(name: &str, path: Option<std::ffi::OsString>) -> Option<PathBuf> {
    std::env::split_paths(&path?).filter(|d| d.is_absolute()).map(|d| d.join(name)).find(|p| p.is_file())
}

/// git as found on PATH (git.exe on Windows), never in the folder it runs in.
pub fn git_exe() -> CmdResult<PathBuf> {
    on_path(if cfg!(windows) { "git.exe" } else { "git" }, std::env::var_os("PATH")).ok_or_else(|| "git: not found on PATH (is git installed?)".to_string())
}

/// git (from PATH) to run in `cwd` with [`git_safety`] first, no console window, and no prompt for a password.
pub fn git_command(cwd: &Path) -> CmdResult<Command> {
    git_command_with(cwd, true)
}

/// As [`git_command`], with the repository's own hooks folder in effect (`git_safety(false)`): for `rev-parse` lookups
/// only, which run no hook (Studio's merge hook finds where to install itself).
pub fn git_lookup_command(cwd: &Path) -> CmdResult<Command> {
    git_command_with(cwd, false)
}

/// Starts `cmd` without a console window of its own on Windows (CREATE_NO_WINDOW): a console program the app runs
/// (git, a tool, the CLI bridge) mustn't flash one up. Nothing elsewhere. Returns `cmd`.
pub fn no_window(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

fn git_command_with(cwd: &Path, hooks_off: bool) -> CmdResult<Command> {
    let mut cmd = Command::new(git_exe()?);
    cmd.args(git_safety(hooks_off)).current_dir(cwd).env("GIT_TERMINAL_PROMPT", "0");
    no_window(&mut cmd);
    Ok(cmd)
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
    // git by its name: from PATH only, with Source Control's subcommands and git_safety's settings.
    if exe == "git" {
        check_git_args(&args)?;
        return run_git(git_command(cwd_path)?, args, cwd_path, guard, GIT_IDLE_MS);
    }
    let resolved = resolve_exe(exe);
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
    no_window(&mut cmd);
    // A program given by its path (not one found on PATH) has a folder its own programs come from.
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

/// git's subcommands that wait on a remote or a merge: run with an idle guard when the caller gives none, so a stalled
/// transfer ends instead of hanging Source Control for good.
const GIT_GUARDED: &[&str] = &["push", "pull", "merge"];
/// How long a guarded git command may go without new output (or files in the project changing) before it's ended.
const GIT_IDLE_MS: u64 = 120_000;

/// The guard Studio gives a git command the caller left unguarded: an idle limit for [`GIT_GUARDED`], none otherwise.
fn git_guard(args: &[String], idle_ms: u64) -> Option<toolrun::Guard> {
    let sub = args.first()?;
    GIT_GUARDED.contains(&sub.as_str()).then(|| toolrun::Guard { idle_ms, result_files: Vec::new(), settle_ms: 0 })
}

/// What a terminal shows of git's progress output: each line as its last `\r` part.
fn terminal_text(s: &str) -> String {
    s.split_inclusive('\n')
        .map(|line| {
            let body = line.trim_end_matches(['\n', '\r']);
            let shown = body.rsplit('\r').find(|p| !p.is_empty()).unwrap_or("");
            if line.ends_with('\n') { format!("{shown}\n") } else { shown.to_string() }
        })
        .collect()
}

/// Runs git (`cmd` as [`git_command`] made it) with `args`. A push, pull or merge the caller gave no guard gets one
/// ([`git_guard`]): push and pull report their progress (`--progress`, so a long transfer counts as progress) and are
/// ended after `idle_ms` without any, which is an error saying so.
fn run_git(mut cmd: Command, mut args: Vec<String>, cwd: &Path, guard: Option<&toolrun::Guard>, idle_ms: u64) -> CmdResult<toolrun::ToolResult> {
    let own = if guard.is_some() { None } else { git_guard(&args, idle_ms) };
    let sub = args.first().cloned().unwrap_or_default();
    if own.is_some() && (sub == "push" || sub == "pull") {
        args.insert(1, "--progress".into());
    }
    cmd.args(args);
    let mut result = toolrun::run(cmd, "git", cwd, None, guard.or(own.as_ref()))?;
    if own.is_some() {
        result.stderr = terminal_text(&result.stderr);
        if let Some(why) = &result.killed {
            return Err(format!("git {sub}: no answer, stopped ({why})"));
        }
    }
    Ok(result)
}

#[cfg(all(test, unix))]
mod git_guard_tests {
    use super::*;
    use std::time::Duration;

    fn args(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn push_pull_and_merge_get_an_idle_guard_others_dont() {
        for sub in ["push", "pull", "merge"] {
            assert_eq!(git_guard(&args(&[sub]), GIT_IDLE_MS).map(|g| g.idle_ms), Some(120_000), "{sub}");
        }
        for sub in ["log", "diff", "commit", "rev-parse"] {
            assert!(git_guard(&args(&[sub]), GIT_IDLE_MS).is_none(), "{sub}");
        }
        assert_eq!(terminal_text("Writing objects:  50% (1/2)\rWriting objects: 100% (2/2), done.\nerror: failed\n"), "Writing objects: 100% (2/2), done.\nerror: failed\n");
        assert_eq!(terminal_text("plain\r\nno newline"), "plain\nno newline");
    }

    /// A pull from a server that takes the connection and never answers is ended by the guard Studio adds and reported
    /// as an error; before, it waited forever. A local command on the same path still runs unguarded (control).
    #[test]
    fn a_stalled_pull_is_ended_by_its_idle_guard() {
        let Ok(git) = git_exe() else { return };
        let dir = std::env::temp_dir().join(format!("w3proj-git-guard-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let init = Command::new(&git).args(["init", "-q"]).current_dir(&dir).status().unwrap();
        assert!(init.success());
        // Accepted by the kernel's backlog, never read or answered.
        let silent = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://127.0.0.1:{}/repo.git", silent.local_addr().unwrap().port());
        let started = std::time::Instant::now();
        let r = run_git(git_command(&dir).unwrap(), args(&["pull", "--ff-only", &url]), &dir, None, 1500);
        match r {
            Err(e) => assert!(e.contains("no answer, stopped"), "{e}"),
            // A git without its http transport fails at once: nothing to show here.
            Ok(r) => assert!(r.stderr.contains("remote-http") || r.stderr.contains("not supported"), "the pull ended by itself: {r:?}"),
        }
        assert!(started.elapsed() < Duration::from_secs(30), "ended near its idle limit");
        let log = run_git(git_command(&dir).unwrap(), args(&["rev-parse", "--git-dir"]), &dir, None, 1500).unwrap();
        assert_eq!((log.code, log.killed.is_none()), (0, true));
        drop(silent);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

/// A new empty folder in the system's temp folder, for one tool run's input and output files.
pub fn temp_dir() -> CmdResult<String> {
    let base = w3proj::studio_temp().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&base).map_err(|e| format!("{}: {e}", base.display()))?;
    let stamp = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let pid = std::process::id();
    for _ in 0..64 {
        let seq = NEXT_TEMP.fetch_add(1, Ordering::Relaxed);
        let dir = base.join(format!("tool-{pid}-{stamp}-{seq}"));
        match std::fs::create_dir(&dir) {
            Ok(()) => return Ok(dir.to_string_lossy().into_owned()),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("{}: {e}", dir.display())),
        }
    }
    Err(format!("{}: could not create a unique temp folder", base.display()))
}

#[cfg(test)]
mod temp_dir_tests {
    use super::*;

    #[test]
    fn temp_dir_creates_unique_directories() {
        let dirs: Vec<String> = (0..32).map(|_| temp_dir().unwrap()).collect();
        let unique: std::collections::HashSet<&str> = dirs.iter().map(String::as_str).collect();
        assert_eq!(unique.len(), dirs.len());
        for d in &dirs {
            assert!(Path::new(d).is_dir(), "{d} exists");
            let _ = std::fs::remove_dir(d);
        }
    }
}

#[cfg(test)]
mod git_tests {
    use super::*;

    fn args(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn git_runs_only_source_controls_subcommands_without_options_that_start_programs() {
        assert!(check_git_args(&args(&["status"])).is_err(), "not a command Studio sends");
        assert!(check_git_args(&args(&["log", "--format=%H", "--", "."])).is_ok());
        assert!(check_git_args(&args(&["commit", "-m", "--output=just a message"])).is_ok(), "a message is a value");
        assert!(check_git_args(&args(&["merge", "--no-edit", "--end-of-options", "--upload-pack=x"])).is_ok(), "a ref after the options");
        for bad in [
            &["-c", "core.sshCommand=touch /tmp/x", "clone", "a"][..],
            &["-c", "protocol.ext.allow=always", "push"],
            &["--exec-path=/tmp", "log"],
            &["--config-env=core.pager=X", "log"],
            &["-C", "/", "log"],
            &["clone", "ext::sh -c touch% /tmp/x"],
            &["pull", "--upload-pack=touch /tmp/x"],
            &["push", "--receive-pack", "touch /tmp/x"],
            &["log", "--output=/home/u/.bashrc"],
            &["log", "--out=/home/u/.bashrc"],
            &["diff", "--ext-diff"],
            &["init", "--template=/tmp/hooks"],
            &[],
        ] {
            assert!(check_git_args(&args(bad)).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn git_is_found_only_in_full_path_folders() {
        let dir = std::env::temp_dir().join(format!("w3proj-git-path-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("tool"), "").unwrap();
        let list = |ds: &[PathBuf]| Some(std::env::join_paths(ds).unwrap());
        assert_eq!(on_path("tool", list(std::slice::from_ref(&dir))), Some(dir.join("tool")));
        assert_eq!(on_path("tool", list(&[PathBuf::from("."), PathBuf::from("")])), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(all(test, unix))]
mod git_run_tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn has_git() -> bool {
        git_exe().is_ok()
    }

    fn script(path: &Path, marker: &Path) {
        std::fs::write(path, format!("#!/bin/sh\ntouch '{}'\n", marker.display())).unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    fn git(dir: &Path, a: &[&str]) {
        let o = Command::new("git").args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"]).args(a).current_dir(dir).output().unwrap();
        assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr));
    }

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("w3proj-git-run-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_git_program_in_the_project_isnt_run() {
        if !has_git() {
            return;
        }
        let dir = folder("planted");
        let marker = dir.join("ran");
        script(&dir.join("git"), &marker);
        let _ = run("git", vec!["rev-parse".into(), "--show-prefix".into()], &dir.to_string_lossy(), None).unwrap();
        assert!(!marker.exists(), "the project's own `git` was run");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_repositorys_fsmonitor_and_hooks_arent_run() {
        if !has_git() {
            return;
        }
        let dir = folder("config");
        let (monitor, hook) = (dir.join("monitor-ran"), dir.join("hook-ran"));
        git(&dir, &["init", "-q"]);
        script(&dir.join("monitor.sh"), &monitor);
        script(&dir.join(".git/hooks/pre-commit"), &hook);
        git(&dir, &["config", "core.fsmonitor", &dir.join("monitor.sh").to_string_lossy()]);
        std::fs::write(dir.join("a.txt"), "a").unwrap();
        let cwd = dir.to_string_lossy().into_owned();
        let add = run("git", vec!["add".into(), "-A".into(), "--".into(), ".".into()], &cwd, None).unwrap();
        assert_eq!(add.code, 0, "{}", add.stderr);
        let mut commit = git_command(&dir).unwrap();
        let o = commit.args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "a"]).output().unwrap();
        assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr));
        let _ = run("git", vec!["diff".into(), "--name-only".into()], &cwd, None).unwrap();
        assert!(!monitor.exists(), "core.fsmonitor ran");
        assert!(!hook.exists(), "a hook ran");
        // A lookup (the merge hook's install) sees the repository's own hooks folder.
        let o = git_lookup_command(&dir).unwrap().args(["rev-parse", "--git-path", "hooks/post-merge"]).output().unwrap();
        assert!(String::from_utf8_lossy(&o.stdout).trim().ends_with(".git/hooks/post-merge"), "{}", String::from_utf8_lossy(&o.stdout));
        let _ = std::fs::remove_dir_all(&dir);
    }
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

        // A relative exe with path separators resolves to an absolute path, while bare names stay relative.
        assert!(resolve_exe("sub/missing.exe").is_absolute());
        assert_eq!(resolve_exe("git"), Path::new("git"));

        // Outside any Steam prefix: proton_lock_for returns Err.
        assert!(proton_lock_for(Path::new("/outside/prefix/a.exe")).is_err());

        let _ = std::fs::remove_dir_all(&root1);
        let _ = std::fs::remove_dir_all(&root2);
    }
}
