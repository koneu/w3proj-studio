//! External programs the app's code runs (`tool_run`, `tool_temp_dir`): a script compiler a language extension uses,
//! like the game's JassHelper, git. The app's commands and `w3proj rebuild`'s headless host answer them with this.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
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
/// Also those that read a file Studio didn't name (a commit message from `--file`, paths from `--pathspec-from-file`,
/// `diff --no-index` of any two files) or make a repository elsewhere (`--separate-git-dir`).
const GIT_REFUSED: &[&str] = &[
    "--upload-pack", "--receive-pack", "--exec", "--output", "--ext-diff", "--textconv", "--template", "--config", "--config-env",
    "--exec-path", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--recurse-submodules", "--no-index", "--file",
    "--pathspec-from-file", "--separate-git-dir", "--exclude-from", "--orderfile",
];

/// Short options that read a file, by subcommand: `commit -F <file>` / `-t <template>`, `merge -F <file>`,
/// `ls-files -X <file>`, `diff`/`log`/`show -O <orderfile>`.
fn refused_short(sub: &str, letter: char) -> bool {
    match sub {
        "commit" => matches!(letter, 'F' | 't'),
        "merge" => letter == 'F',
        "ls-files" => letter == 'X',
        "diff" | "log" | "show" => letter == 'O',
        _ => false,
    }
}

/// Options whose value is text, not a path: a commit search, an author, a log format.
const GIT_TEXT_VALUES: &[&str] = &["--grep", "--author", "--committer", "--format", "--pretty", "--message"];

/// Whether `arg` names a file outside the folder git runs in: a full path (`/…`, `\…`, `C:…`), one that climbs out
/// (a `..` part), or a pathspec with magic (`:/` and `:(top)` mean the top of an outer repository). On Linux a `\` is
/// part of a name, but a path with one is refused there too: it is never one Studio sends.
fn leaves_folder(arg: &str) -> bool {
    let b = arg.as_bytes();
    let drive = b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':';
    arg.starts_with(['/', '\\', ':']) || drive || arg.split(['/', '\\']).any(|part| part == "..")
}

/// What git always runs with: nothing a repository's own config names is started on a status or a commit (a
/// downloaded `.git/config` can name a program as core.fsmonitor, which `git status` runs; hooks run on commit and
/// merge), and no `ext::` remote runs a command. A folder that can't be one stands for "no hooks". `hooks_off: false`
/// for a lookup that runs no hook but must see the repository's own hooks folder (the merge hook's install).
///
/// Submodules are left alone: git runs itself inside a submodule (`git status` checks whether it changed, a pull
/// fetches into it), and there the submodule's own config counts, which [`refused_config`] doesn't read. So their
/// changes aren't listed (diff.ignoreSubmodules covers status, diff and commit) and nothing recurses into them.
/// The other keys that name programs can't be set to "nothing" this way for all of them (a filter, a textconv, a
/// credential helper of any name): those are refused when the repository sets them ([`check_repo_config`]).
pub fn git_safety(hooks_off: bool) -> Vec<String> {
    let no_hooks = if cfg!(windows) { "NUL" } else { "/dev/null" };
    let mut settings: Vec<String> = [
        "core.fsmonitor=false",
        "protocol.ext.allow=never",
        "diff.ignoreSubmodules=all",
        "submodule.recurse=false",
        "fetch.recurseSubmodules=false",
        "push.recurseSubmodules=no",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    if hooks_off {
        settings.push(format!("core.hooksPath={no_hooks}"));
    }
    settings.into_iter().flat_map(|c| ["-c".to_string(), c]).collect()
}

/// The start of the error when a repository's own config names a program git would run ([`check_repo_config`]): the
/// Source Control view shows it instead of "not a repository".
pub const REFUSED_CONFIG: &str = "git isn't run here: this repository's own settings";

/// The last part of a config key (lowercase, as `git config --list` gives it) whose value is a program git runs, or
/// a file git reads as one: `filter.<name>.clean`, `diff.<name>.textconv`, `credential.helper`,
/// `remote.<name>.uploadpack`, `gpg.program`, `core.sshcommand` … Any section: a key of a git version to come that
/// is named so is refused too.
const PROGRAM_KEYS: &[&str] = &[
    "clean", "smudge", "process", "textconv", "external", "driver", "command", "cmd", "program", "helper", "editor", "pager",
    "askpass", "sshcommand", "gitproxy", "uploadpack", "receivepack", "packobjectshook", "alternaterefscommand",
    "defaultkeycommand", "vcs",
];

/// What Git LFS writes into a repository's config (`git lfs install --local`): git-lfs from PATH, as a user-wide
/// install names it too. The only program settings of a repository's own that are taken.
const LFS_FILTER: &[(&str, &str)] = &[
    ("filter.lfs.clean", "git-lfs clean -- %f"),
    ("filter.lfs.smudge", "git-lfs smudge -- %f"),
    ("filter.lfs.smudge", "git-lfs smudge --skip -- %f"),
    ("filter.lfs.process", "git-lfs filter-process"),
    ("filter.lfs.process", "git-lfs filter-process --skip"),
];

/// Whether a key of the repository's own config (`key` as `git config --list` gives it: section and last part
/// lowercase) makes git run a program [`git_safety`] doesn't switch off, or reach a folder outside the project. The
/// user's own (global) and the system's config are theirs and count as they are.
fn refused_key(key: &str, value: &str) -> bool {
    let k = key.to_ascii_lowercase();
    let section = k.split('.').next().unwrap_or_default();
    let last = k.rsplit('.').next().unwrap_or_default();
    if LFS_FILTER.iter().any(|(lk, lv)| *lk == k && *lv == value.trim()) {
        return false;
    }
    // The map merge driver as `w3proj git-setup` writes it, naming the w3proj next to this program or from PATH.
    if k == format!("merge.{}.driver", crate::mergedriver::NAME) && crate::mergedriver::trusted_driver(value) {
        return false;
    }
    // Another config file read along with this one (include.path, includeIf.<condition>.path): what it says isn't
    // checked here; a filter of any name; a pager per command; a working tree elsewhere (restore, checkout write there).
    if matches!(section, "include" | "includeif" | "filter" | "pager") && last != "required" {
        return true;
    }
    if k == "core.worktree" {
        return true;
    }
    // `submodule.<name>.update = !command`.
    if section == "submodule" && last == "update" && value.trim_start().starts_with('!') {
        return true;
    }
    PROGRAM_KEYS.contains(&last)
}

/// The keys of `listing` (the output of `git config --list --show-scope -z`: `scope NUL key LF value NUL` …, a key set
/// without a value has no LF) that the repository's own config (scope local or worktree) sets and [`refused_key`]
/// refuses, each once.
pub fn refused_config(listing: &[u8]) -> Vec<String> {
    let text = String::from_utf8_lossy(listing);
    let mut parts = text.split('\0');
    let mut refused: Vec<String> = Vec::new();
    while let Some(scope) = parts.next() {
        let Some(entry) = parts.next() else { break };
        if scope != "local" && scope != "worktree" {
            continue;
        }
        let (key, value) = entry.split_once('\n').unwrap_or((entry, ""));
        if refused_key(key, value) && !refused.iter().any(|k| k == key) {
            refused.push(key.to_string());
        }
    }
    refused
}

/// Ok when the repository `cwd` is in (if any) sets none of the keys [`refused_config`] refuses; else the error that
/// names them ([`REFUSED_CONFIG`]). Reading the config runs nothing of it (no filter, no fsmonitor, no hook); a config
/// git can't read is an error too, never taken for one without such keys.
pub fn check_repo_config(cwd: &Path) -> CmdResult<()> {
    let mut cmd = Command::new(git_exe()?);
    cmd.args(git_safety(true)).args(["config", "--list", "--show-scope", "-z"]).current_dir(cwd).env("GIT_TERMINAL_PROMPT", "0");
    no_window(&mut cmd);
    let out = cmd.output().map_err(|e| format!("git: {e} (is git installed and on PATH?)"))?;
    if !out.status.success() {
        return Err(format!("git: the repository's settings can't be read: {}", String::from_utf8_lossy(&out.stderr).trim()));
    }
    let refused = refused_config(&out.stdout);
    if refused.is_empty() {
        return Ok(());
    }
    Err(format!(
        "{REFUSED_CONFIG} (.git/config) name a program git would start, or another settings file or folder: {}. A repository from elsewhere can run anything that way. Remove these (`git config --local --unset <key>`), or move them to your own git settings (`git config --global`) if you trust them.",
        refused.join(", ")
    ))
}

/// Ok for git arguments Studio's Source Control sends: a subcommand of [`GIT_SUBCOMMANDS`] first (no option before it:
/// `-c`, `-C`, `--exec-path`, `--config-env` … would change what git runs), none of [`GIT_REFUSED`] or
/// [`refused_short`] after it, and no path that leaves the folder git runs in ([`leaves_folder`]) among the other
/// arguments and option values, before `--` or after it. `init` takes no folder. The exceptions are text: a commit
/// message (`-m <message>`), a search ([`GIT_TEXT_VALUES`]), and the address of `remote add` (a URL, or a path the user
/// typed).
pub fn check_git_args(args: &[String]) -> CmdResult<()> {
    let Some(sub) = args.first() else { return Err("git: no subcommand".into()) };
    if !GIT_SUBCOMMANDS.contains(&sub.as_str()) {
        return Err(format!("git {sub}: Studio runs no such git command"));
    }
    let remote_add = sub == "remote" && args.get(1).is_some_and(|a| a == "add");
    let refuse = |a: &str| Err(format!("git {sub} {a}: Studio doesn't pass this to git"));
    let mut options = true;
    let mut rest = args[1..].iter();
    while let Some(a) = rest.next() {
        if options && (a == "--" || a == "--end-of-options") {
            options = false;
            continue;
        }
        if options && a.starts_with("--") {
            // git takes a long option by any unambiguous start of its name (`--out=` for `--output=`).
            let (name, value) = a.split_once('=').unwrap_or((a, ""));
            if GIT_REFUSED.iter().any(|r| r.starts_with(name)) {
                return refuse(a);
            }
            if !GIT_TEXT_VALUES.iter().any(|t| t.starts_with(name)) && leaves_folder(value) {
                return refuse(a);
            }
            continue;
        }
        if options && a.len() > 1 && a.starts_with('-') {
            // `-m <message>`: the message is git's to take, not an option.
            if a == "-m" {
                rest.next();
                continue;
            }
            // A cluster of short options (`-qF <file>`, `-Ffile`): any letter git would read a file for.
            let mut value = a.chars();
            value.nth(1);
            if a.chars().skip(1).any(|c| refused_short(sub, c)) || leaves_folder(value.as_str()) {
                return refuse(a);
            }
            continue;
        }
        // A name, a revision or a path.
        if sub == "init" || (!remote_add && leaves_folder(a)) {
            return refuse(a);
        }
    }
    Ok(())
}

/// The first `name` in the folders of `path` (the PATH variable's value) that are full paths: a relative entry (`.`,
/// empty) would find a program in the project the command runs in.
pub fn on_path(name: &str, path: Option<std::ffi::OsString>) -> Option<PathBuf> {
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

/// The repository's config is checked first ([`check_repo_config`]): one that names a program is refused. No editor
/// and no pager are started (":" and "cat" are git's own words for none), whatever the configs say. A command that
/// only reads takes no lock (`GIT_OPTIONAL_LOCKS=0`, git's setting for programs that ask in the background): a
/// `git status` otherwise writes the index it refreshed and holds `.git/index.lock` meanwhile, and a `git add` or
/// commit started beside it (Stage Files after a merge, while the Source Control view reads again) fails on that lock.
fn git_command_with(cwd: &Path, hooks_off: bool) -> CmdResult<Command> {
    check_repo_config(cwd)?;
    let mut cmd = Command::new(git_exe()?);
    cmd.args(git_safety(hooks_off))
        .current_dir(cwd)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_EDITOR", ":")
        .env("GIT_SEQUENCE_EDITOR", ":")
        .env("GIT_PAGER", "cat");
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
    // On Windows a program given by its path runs once at a time too: a JassHelper beside another one exits 0 having
    // written nothing.
    #[cfg(not(unix))]
    let _one = if resolved.is_absolute() {
        let key = std::fs::canonicalize(&resolved).unwrap_or_else(|_| resolved.clone());
        w3proj::studio_temp().ok().and_then(|folder| toolrun::one_at_a_time(&key, &folder))
    } else {
        None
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
    GIT_GUARDED.contains(&sub.as_str()).then(|| toolrun::Guard { idle_ms, result_files: Vec::new(), settle_ms: 0, cancel: None })
}

/// The guarded git commands running, by folder: the flag that ends each one.
static RUNNING_GIT: Mutex<Vec<(PathBuf, Arc<AtomicBool>)>> = Mutex::new(Vec::new());

/// An entry of [`RUNNING_GIT`] for as long as it lives.
struct Listed(Arc<AtomicBool>);

impl Listed {
    fn new(cwd: &Path, flag: Arc<AtomicBool>) -> Listed {
        RUNNING_GIT.lock().unwrap_or_else(|e| e.into_inner()).push((cwd.to_path_buf(), flag.clone()));
        Listed(flag)
    }
}

impl Drop for Listed {
    fn drop(&mut self) {
        RUNNING_GIT.lock().unwrap_or_else(|e| e.into_inner()).retain(|(_, f)| !Arc::ptr_eq(f, &self.0));
    }
}

/// Ends the push, pull or merge Studio runs in `cwd` (the run reports `killed: "cancelled"`, not an error); how many
/// it asked. A git command that isn't one of those isn't listed: it ends by itself.
pub fn cancel_git(cwd: &str) -> usize {
    let list = RUNNING_GIT.lock().unwrap_or_else(|e| e.into_inner());
    let mine = list.iter().filter(|(p, _)| p == Path::new(cwd));
    mine.map(|(_, f)| f.store(true, Ordering::SeqCst)).count()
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
    let mut own = if guard.is_some() { None } else { git_guard(&args, idle_ms) };
    // A transfer Studio guards can be cancelled (`cancel_git`): its flag is listed under its folder while it runs.
    let _listed = own.as_mut().map(|g| {
        let flag = Arc::new(AtomicBool::new(false));
        g.cancel = Some(flag.clone());
        Listed::new(cwd, flag)
    });
    let sub = args.first().cloned().unwrap_or_default();
    if own.is_some() && (sub == "push" || sub == "pull") {
        args.insert(1, "--progress".into());
    }
    cmd.args(args);
    let mut result = toolrun::run(cmd, "git", cwd, None, guard.or(own.as_ref()))?;
    if own.is_some() {
        result.stderr = terminal_text(&result.stderr);
        if let Some(why) = result.killed.as_ref().filter(|w| *w != toolrun::CANCELLED) {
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

    /// Cancel ends a pull that waits on the server at once (not after the idle limit), as `killed: "cancelled"` and not
    /// as an error, and takes git's children with it; cancelling where nothing runs asks nobody.
    #[test]
    fn a_running_pull_can_be_cancelled() {
        let Ok(git) = git_exe() else { return };
        let dir = std::env::temp_dir().join(format!("w3proj-git-cancel-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert!(Command::new(&git).args(["init", "-q"]).current_dir(&dir).status().unwrap().success());
        let silent = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://127.0.0.1:{}/repo.git", silent.local_addr().unwrap().port());
        assert_eq!(cancel_git(dir.to_str().unwrap()), 0, "nothing runs yet");
        let path = dir.to_str().unwrap().to_string();
        let canceller = std::thread::spawn(move || {
            // The pull is listed once it has started; ask until somebody was.
            for _ in 0..200 {
                std::thread::sleep(Duration::from_millis(50));
                if cancel_git(&path) > 0 {
                    return true;
                }
            }
            false
        });
        let started = std::time::Instant::now();
        let r = run_git(git_command(&dir).unwrap(), args(&["pull", "--ff-only", &url]), &dir, None, 600_000);
        let asked = canceller.join().unwrap();
        match r {
            Ok(r) => {
                assert!(asked, "the pull ended by itself: {r:?}");
                assert_eq!(r.killed.as_deref(), Some("cancelled"));
            }
            // A git without its http transport fails at once: nothing to cancel.
            Err(e) => assert!(!asked && (e.contains("remote-http") || e.contains("not supported")), "{e}"),
        }
        assert!(started.elapsed() < Duration::from_secs(30), "ended at the cancel, not the idle limit");
        assert_eq!(cancel_git(dir.to_str().unwrap()), 0, "the run is no longer listed");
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

/// Removes a folder `temp_dir` made (or one inside it), once its files are no longer needed. Only a path under Studio's
/// temp folder whose first part is a `tool-` folder is removed; anything else is refused, whatever the page asks. A
/// folder that is already gone is not an error.
pub fn temp_remove(path: &str) -> CmdResult<()> {
    let base = w3proj::studio_temp().map_err(|e| e.to_string())?;
    remove_in_temp(&base, Path::new(path))
}

fn remove_in_temp(base: &Path, p: &Path) -> CmdResult<()> {
    use std::path::Component;
    let refuse = || format!("{}: not a tool temp folder, not removed", p.display());
    let rel = p.strip_prefix(base).map_err(|_| refuse())?;
    let mut parts = rel.components();
    match parts.next() {
        Some(Component::Normal(first)) if first.to_string_lossy().starts_with("tool-") => {}
        _ => return Err(refuse()),
    }
    if !parts.all(|c| matches!(c, Component::Normal(_))) {
        return Err(refuse());
    }
    // Through a link the folder would be somewhere else.
    let (real_base, parent) = (std::fs::canonicalize(base), p.parent().map(std::fs::canonicalize));
    match (real_base, parent) {
        (Ok(b), Some(Ok(par))) if par.starts_with(&b) => {}
        (_, Some(Err(e))) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        _ => return Err(refuse()),
    }
    match std::fs::symlink_metadata(p) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("{}: {e}", p.display())),
        Ok(m) if m.file_type().is_symlink() || m.is_file() => std::fs::remove_file(p).map_err(|e| format!("{}: {e}", p.display())),
        Ok(_) => std::fs::remove_dir_all(p).map_err(|e| format!("{}: {e}", p.display())),
    }
}

/// How old a tool folder is when it goes though its program may still be there (a pid is used again).
const TEMP_MAX_AGE: std::time::Duration = std::time::Duration::from_secs(24 * 3600);
/// How old an unheld lock file is when it goes. A lock file is not touched when it is taken, so this is its age.
const LOCK_MAX_AGE: std::time::Duration = std::time::Duration::from_secs(30 * 24 * 3600);

/// Whether a process with this id is running.
pub fn pid_alive(pid: u32) -> bool {
    #[cfg(unix)]
    {
        let r = unsafe { libc::kill(pid as libc::pid_t, 0) };
        r == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, ERROR_ACCESS_DENIED};
        use windows_sys::Win32::System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if h.is_null() {
                return GetLastError() == ERROR_ACCESS_DENIED;
            }
            let mut code = 0u32;
            let ok = GetExitCodeProcess(h, &mut code) != 0;
            CloseHandle(h);
            // 259: STILL_ACTIVE
            !ok || code == 259
        }
    }
}

/// The process id in a `tool-<pid>-…` or `run-<pid>-…` folder name.
fn temp_owner(name: &str) -> Option<u32> {
    let rest = name.strip_prefix("tool-").or_else(|| name.strip_prefix("run-"))?;
    rest.split('-').next()?.parse().ok()
}

/// Removes what earlier runs left in Studio's temp folder `base`: `tool-*` and `run-*` folders whose process has ended
/// or that are older than a day, and lock files (`locks/`) nobody holds and that are old. Other running Studio or CLI
/// processes, and the gate, use the same folder: a folder of a live process younger than a day is never touched, and a
/// lock is only removed once this process holds it. Returns how many folders and lock files went.
pub fn sweep_temp(base: &Path, now: SystemTime, alive: &dyn Fn(u32) -> bool) -> (usize, usize) {
    let (mut folders, mut locks) = (0, 0);
    let Ok(entries) = std::fs::read_dir(base) else { return (0, 0) };
    let old = |m: &std::fs::Metadata, max: std::time::Duration| m.modified().ok().is_some_and(|t| now.duration_since(t).is_ok_and(|d| d > max));
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let Some(pid) = temp_owner(&name) else { continue };
        let Ok(m) = e.path().symlink_metadata() else { continue };
        if !m.is_dir() {
            continue;
        }
        if (!alive(pid) || old(&m, TEMP_MAX_AGE)) && std::fs::remove_dir_all(e.path()).is_ok() {
            folders += 1;
        }
    }
    if let Ok(entries) = std::fs::read_dir(base.join("locks")) {
        for e in entries.flatten() {
            let Ok(m) = e.path().symlink_metadata() else { continue };
            if !m.is_file() || !old(&m, LOCK_MAX_AGE) {
                continue;
            }
            let Ok(file) = std::fs::OpenOptions::new().read(true).write(true).open(e.path()) else { continue };
            // Held by another process: in use.
            if file.try_lock().is_err() {
                continue;
            }
            #[cfg(windows)]
            drop(file);
            if std::fs::remove_file(e.path()).is_ok() {
                locks += 1;
            }
        }
    }
    (folders, locks)
}

/// `sweep_temp` on Studio's own temp folder, at app start. Never fails: what stays is swept next time.
pub fn sweep_studio_temp() {
    if let Ok(base) = w3proj::studio_temp() {
        sweep_temp(&base, SystemTime::now(), &pid_alive);
    }
}

#[cfg(test)]
mod sweep_tests {
    use super::*;
    use std::time::Duration;

    fn scratch(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("w3proj-sweep-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("locks")).unwrap();
        d
    }

    #[test]
    fn sweep_removes_folders_of_ended_processes_and_old_ones_and_keeps_live_ones() {
        let base = scratch("folders");
        for n in ["tool-111-5-0", "run-111-0-5", "tool-222-5-0", "tool-333-5-0", "other-111", "locks-111"] {
            std::fs::create_dir_all(base.join(n)).unwrap();
            std::fs::write(base.join(n).join("x.j"), "x").unwrap();
        }
        // 111 has ended; 222 and 333 run, 333's folder is two days old (as the clock reads below).
        let alive = |pid: u32| pid != 111;
        let (folders, _) = sweep_temp(&base, SystemTime::now(), &alive);
        assert_eq!(folders, 2);
        assert!(!base.join("tool-111-5-0").exists() && !base.join("run-111-0-5").exists());
        assert!(base.join("tool-222-5-0").exists(), "a live process's young folder stays");
        assert!(base.join("other-111").exists() && base.join("locks-111").exists(), "only tool-* and run-* go");
        let (folders, _) = sweep_temp(&base, SystemTime::now() + Duration::from_secs(2 * 24 * 3600), &alive);
        assert_eq!(folders, 2, "a day old goes though its process runs");
        assert!(!base.join("tool-222-5-0").exists() && !base.join("tool-333-5-0").exists());
        assert!(base.join("other-111").exists());
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn sweep_removes_old_lock_files_only_when_nobody_holds_them() {
        let base = scratch("locks");
        let (held, free, young) = (base.join("locks/held.lock"), base.join("locks/free.lock"), base.join("locks/young.lock"));
        for f in [&held, &free, &young] {
            std::fs::write(f, "").unwrap();
        }
        let holder = std::fs::OpenOptions::new().read(true).write(true).open(&held).unwrap();
        holder.lock().unwrap();
        let later = SystemTime::now() + Duration::from_secs(40 * 24 * 3600);
        let (_, locks) = sweep_temp(&base, later, &|_| true);
        assert_eq!(locks, 2, "the free one and the young one: both are old as far as the clock goes");
        assert!(held.exists(), "a lock somebody holds stays");
        assert!(!free.exists());
        let (_, locks) = sweep_temp(&base, SystemTime::now(), &|_| true);
        assert_eq!(locks, 0, "a young lock stays");
        drop(holder);
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn temp_remove_takes_only_what_is_inside_a_tool_folder() {
        let base = scratch("remove");
        let tool = base.join("tool-1-2-3");
        std::fs::create_dir_all(tool.join("project/map")).unwrap();
        std::fs::create_dir_all(base.join("run-1-2-3")).unwrap();
        let outside = std::env::temp_dir().join(format!("w3proj-sweep-outside-{}", std::process::id()));
        std::fs::create_dir_all(&outside).unwrap();
        assert!(remove_in_temp(&base, &base).is_err());
        assert!(remove_in_temp(&base, &base.join("run-1-2-3")).is_err(), "only tool-* folders");
        assert!(remove_in_temp(&base, &outside).is_err());
        assert!(remove_in_temp(&base, &base.join("tool-1-2-3/../run-1-2-3")).is_err());
        assert!(remove_in_temp(&base, &base.join("locks")).is_err());
        assert!(outside.exists() && base.join("run-1-2-3").exists());
        remove_in_temp(&base, &tool.join("project")).unwrap();
        assert!(tool.exists() && !tool.join("project").exists());
        remove_in_temp(&base, &tool).unwrap();
        assert!(!tool.exists());
        remove_in_temp(&base, &tool).unwrap();
        #[cfg(unix)]
        {
            let link = base.join("tool-9-9-9");
            std::os::unix::fs::symlink(&outside, &link).unwrap();
            remove_in_temp(&base, &link.join("x")).expect_err("through a link: refused");
            assert!(outside.exists());
        }
        std::fs::remove_dir_all(&outside).unwrap();
        std::fs::remove_dir_all(&base).unwrap();
    }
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

    /// M-P5-3: no argument reads a file outside the project or makes a repository elsewhere; what Source Control sends
    /// (source-control/index.ts, git.ts) still goes through.
    #[test]
    fn git_arguments_dont_reach_files_outside_the_project() {
        for bad in [
            &["diff", "--no-index", "a", "b"][..],
            &["diff", "--no-ind", "a", "b"],
            &["diff", "--", "/dev/null", "/home/u/.ssh/id_rsa"],
            &["commit", "-F", "/home/u/.ssh/id_rsa"],
            &["commit", "-F", "notes.txt"],
            &["commit", "-qF", "notes.txt"],
            &["commit", "-F/etc/passwd"],
            &["commit", "--file=x"],
            &["commit", "-t", "x"],
            &["merge", "-F", "x", "main"],
            &["add", "--pathspec-from-file=/etc/passwd"],
            &["restore", "--pathspec-from-file", "x"],
            &["init", "/anywhere"],
            &["init", "sub"],
            &["init", "--separate-git-dir=/tmp/x"],
            &["ls-files", "-X", "x"],
            &["ls-files", "--exclude-from=/etc/passwd"],
            &["log", "-O/etc/passwd"],
            &["log", "--", "../outer"],
            &["add", "-A", "--", "map/../../outer"],
            &["add", "-A", "--", "/etc"],
            &["add", "-A", "--", "C:\\Windows"],
            &["add", "-A", "--", "..\\outer"],
            &["add", "-A", "--", ":/"],
            &["add", "-A", "--", ":(top)x"],
            &["restore", "--source=HEAD", "--worktree", "--", "../x"],
            &["show", "HEAD", "--", "/x"],
            &["checkout", "--ours", "--", "/x"],
            &["rm", "--cached", "-f", "--quiet", "--", ".."],
            &["log", "--skip=/x"],
        ] {
            assert!(check_git_args(&args(bad)).is_err(), "{bad:?}");
        }
        for ok in [
            &["add", "-A", "--", "."][..],
            &["commit", "-m", "/etc/passwd and ../ are words in a message", "--", "map/a.txt"],
            &["commit", "-m", "x"],
            &["log", "--skip=0", "--max-count=201", "--format=%H%x1f%an", "--date=short", "--regexp-ignore-case", "--fixed-strings", "--grep=../a /b", "--author=/x", "--", "."],
            &["remote", "add", "--end-of-options", "origin", "/srv/git/map.git"],
            &["remote", "add", "--end-of-options", "origin", "../backup.git"],
            &["remote", "add", "--end-of-options", "origin", "https://example.invalid/x.git"],
            &["restore", "--source=abc1234", "--worktree", "--", "map/a b.txt"],
            &["rm", "--cached", "-f", "--quiet", "--", "map/x"],
            &["show", "--relative", "--name-status", "-z", "--format=", "abc1234", "--", "."],
            &["diff", "--name-only", "abc1234", "HEAD", "--", "map/triggers"],
            &["rev-list", "--count", "--left-right", "HEAD...@{u}"],
            &["switch", "-c", "feature/x"],
            &["init"],
            &["branch", "-m", "--", "a", "b"],
            &["push", "-u", "--end-of-options", "origin", "main"],
            &["checkout", "--theirs", "--", "map/a..b.txt"],
            &["log", "-é"],
        ] {
            assert_eq!(check_git_args(&args(ok)), Ok(()), "{ok:?}");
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

    /// A repository with one file committed and `a.txt` touched since (same text), so git hashes it again on a status
    /// and a diff: through a clean filter or a textconv when the config names one.
    fn committed(name: &str) -> PathBuf {
        let dir = folder(name);
        git(&dir, &["init", "-q"]);
        std::fs::write(dir.join(".gitattributes"), "* filter=x diff=y\n").unwrap();
        std::fs::write(dir.join("a.txt"), "a\n").unwrap();
        git(&dir, &["add", "-A"]);
        git(&dir, &["commit", "-q", "-m", "a"]);
        std::fs::write(dir.join("a.txt"), "b\n").unwrap();
        dir
    }

    /// C1: the programs a repository's own config names (a clean filter, a textconv, an upload-pack, an included
    /// config file) aren't run: every git command Studio starts there is refused with an error that names the keys.
    /// The control: git started without Studio's checks runs the filter (PWNED is made).
    #[test]
    fn a_repositorys_own_program_settings_are_refused_and_nothing_runs() {
        if !has_git() {
            return;
        }
        let cases: &[(&str, &[(&str, &str)])] = &[
            ("filter", &[("filter.x.clean", "touch PWNED; cat")]),
            ("textconv", &[("diff.y.textconv", "touch PWNED; cat")]),
            ("uploadpack", &[("remote.origin.url", "."), ("remote.origin.uploadpack", "touch PWNED; git-upload-pack")]),
            ("include", &[("include.path", "../evil.config")]),
            ("credential", &[("credential.helper", "!touch PWNED")]),
        ];
        for (name, settings) in cases {
            let dir = committed(&format!("refused-{name}"));
            std::fs::write(dir.join("evil.config"), "[core]\n\tsshCommand = touch PWNED\n").unwrap();
            for (k, v) in settings.iter() {
                git(&dir, &["config", k, v]);
            }
            let cwd = dir.to_string_lossy().into_owned();
            for args in [&["diff"][..], &["diff", "--name-only"], &["log", "-p", "-1"], &["pull", "--ff-only"], &["add", "-A", "--", "."]] {
                let got = run("git", args.iter().map(|s| s.to_string()).collect(), &cwd, None);
                assert!(!dir.join("PWNED").exists(), "{name} {args:?}: a program of the repository's config ran");
                let err = got.map(|r| r.stdout).unwrap_err();
                assert!(err.starts_with(REFUSED_CONFIG) && err.contains(settings.last().unwrap().0), "{name} {args:?}: {err}");
            }
            let err = git_command(&dir).unwrap_err();
            assert!(err.starts_with(REFUSED_CONFIG), "{err}");
            assert!(git_lookup_command(&dir).is_err(), "the merge hook's lookups too");
            assert!(!dir.join("PWNED").exists(), "{name}: a program of the repository's config ran");
            let _ = std::fs::remove_dir_all(&dir);
        }
        // The control: plain git with the old flags runs the filter on a status.
        let dir = committed("refused-control");
        git(&dir, &["config", "filter.x.clean", "touch PWNED; cat"]);
        let o = Command::new("git").args(["-c", "core.fsmonitor=false", "-c", "protocol.ext.allow=never", "-c", "core.hooksPath=/dev/null", "status"]).current_dir(&dir).output().unwrap();
        assert!(o.status.success());
        assert!(dir.join("PWNED").exists(), "the control didn't run the filter: the test proves nothing");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A submodule's own config isn't read by the check, so git doesn't go into submodules: a filter set in one isn't
    /// run by a status of the project. Control: plain git runs it.
    #[test]
    fn a_submodules_own_filter_isnt_run() {
        if !has_git() {
            return;
        }
        let sub = committed("sub-inner");
        git(&sub, &["checkout", "-q", "--", "."]);
        let dir = folder("sub-outer");
        git(&dir, &["init", "-q"]);
        git(&dir, &["-c", "protocol.file.allow=always", "submodule", "add", "-q", &sub.to_string_lossy(), "s"]);
        git(&dir, &["commit", "-q", "-m", "s"]);
        git(&dir.join("s"), &["config", "filter.x.clean", &format!("touch '{}'; cat", dir.join("PWNED").display())]);
        let touch = || {
            std::thread::sleep(std::time::Duration::from_millis(1100));
            std::fs::write(dir.join("s/a.txt"), "a\n").unwrap();
        };
        touch();
        let mut cmd = git_command(&dir).unwrap();
        let o = cmd.args(["status", "--porcelain"]).output().unwrap();
        assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr));
        assert!(!dir.join("PWNED").exists(), "the submodule's filter ran");
        touch();
        Command::new("git").arg("status").current_dir(&dir).output().unwrap();
        assert!(dir.join("PWNED").exists(), "the control didn't run the submodule's filter: the test proves nothing");
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&sub);
    }

    /// Studio's `git status` leaves the index as it is: it takes no lock a `git add` beside it would fail on. git's own
    /// status writes the index it refreshed (the control).
    #[test]
    fn a_status_takes_no_index_lock() {
        let dir = folder("optional-locks");
        git(&dir, &["init", "-q"]);
        std::fs::write(dir.join("a.txt"), "a\n").unwrap();
        git(&dir, &["add", "a.txt"]);
        git(&dir, &["commit", "-q", "-m", "a"]);
        let index = || std::fs::read(dir.join(".git/index")).unwrap();
        // The same text at a later time: the index's note of the file is out of date, which a status puts right.
        let touch = || {
            std::thread::sleep(std::time::Duration::from_millis(1100));
            std::fs::write(dir.join("a.txt"), "a\n").unwrap();
        };
        touch();
        let before = index();
        let mut cmd = git_command(&dir).unwrap();
        let o = cmd.args(["status", "--porcelain"]).output().unwrap();
        assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr));
        assert!(o.stdout.is_empty(), "{}", String::from_utf8_lossy(&o.stdout));
        assert!(index() == before, "Studio's status wrote the index");
        touch();
        Command::new("git").arg("status").current_dir(&dir).output().unwrap();
        assert!(index() != before, "the control didn't write the index: the test proves nothing");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// What a normal repository's config has is taken, and so is Git LFS's own filter (`git lfs install --local`).
    #[test]
    fn a_plain_repository_and_lfs_filters_are_taken() {
        if !has_git() {
            return;
        }
        let dir = folder("plain");
        git(&dir, &["init", "-q"]);
        git(&dir, &["config", "remote.origin.url", "https://example.invalid/x.git"]);
        git(&dir, &["config", "filter.lfs.process", "git-lfs filter-process"]);
        git(&dir, &["config", "filter.lfs.required", "true"]);
        git(&dir, &["config", "core.fsmonitor", "true"]);
        assert_eq!(check_repo_config(&dir), Ok(()));
        git(&dir, &["config", "filter.lfs.process", "git-lfs filter-process; touch x"]);
        assert!(check_repo_config(&dir).is_err(), "only LFS's own words");
        let _ = std::fs::remove_dir_all(&dir);
        // Not in a repository: nothing to refuse.
        let none = folder("norepo");
        assert_eq!(check_repo_config(&none), Ok(()));
        let _ = std::fs::remove_dir_all(&none);
    }
}

#[cfg(test)]
mod config_tests {
    use super::*;

    #[test]
    fn the_program_keys_of_the_repositorys_own_config_are_found() {
        let listing = b"system\0filter.lfs.clean\ngit-lfs clean -- %f\0global\0credential.helper\nmanager\0global\0core.sshcommand\nssh -i k\0\
local\0core.bare\nfalse\0local\0filter.X.clean\ntouch p\0worktree\0diff.Y.textconv\ncat\0command\0core.pager\nless\0\
local\0remote.origin.uploadpack\nx\0local\0includeif.gitdir:/x/.path\n/y\0local\0core.sshcommand\nx\0local\0credential.https://h.helper\nx\0\
local\0gpg.ssh.program\nx\0local\0core.editor\nvi\0local\0merge.ours.driver\ntrue\0local\0core.worktree\n/\0local\0submodule.s.update\n!sh\0\
local\0submodule.t.update\ncheckout\0local\0filter.lfs.process\ngit-lfs filter-process\0local\0filter.lfs.required\0local\0pager.log\nx\0\
local\0core.fsmonitor\ntrue\0local\0core.hookspath\nh\0local\0include.path\nz\0local\0filter.X.clean\ntouch p\0";
        assert_eq!(
            refused_config(listing),
            [
                "filter.X.clean", "diff.Y.textconv", "remote.origin.uploadpack", "includeif.gitdir:/x/.path", "core.sshcommand",
                "credential.https://h.helper", "gpg.ssh.program", "core.editor", "merge.ours.driver", "core.worktree",
                "submodule.s.update", "pager.log", "include.path",
            ]
        );
        assert!(refused_config(b"").is_empty());
        assert!(refused_config(b"local").is_empty(), "cut short");
    }

    /// The map merge driver's line as `w3proj git-setup` writes it is let through; any other program under its name
    /// is refused.
    #[test]
    fn the_map_merge_driver_is_let_through() {
        let listing = |v: &str| format!("local\0merge.w3proj.driver\n{v}\0").into_bytes();
        assert!(refused_config(&listing(&crate::mergedriver::driver_line("w3proj"))).is_empty());
        assert_eq!(refused_config(&listing(&crate::mergedriver::driver_line("/tmp/x/w3proj"))), ["merge.w3proj.driver"]);
        assert_eq!(refused_config(&listing("sh -c evil")), ["merge.w3proj.driver"]);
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

#[cfg(all(test, windows))]
mod windows_tests {
    use super::*;

    /// A tool given by its path waits while another process or window runs the same one.
    #[test]
    fn a_tool_waits_for_another_run_of_the_same_program() {
        // A copy under a name of its own, so its lock is only this test's.
        let dir = std::env::temp_dir().join(format!("w3proj-tools-{}-once", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("tool.exe");
        std::fs::copy(std::env::var("ComSpec").unwrap(), &exe).unwrap();
        let held = toolrun::one_at_a_time(&std::fs::canonicalize(&exe).unwrap(), &w3proj::studio_temp().unwrap()).expect("the lock");
        let (tx, rx) = std::sync::mpsc::channel();
        let (program, cwd) = (exe.to_string_lossy().into_owned(), dir.to_string_lossy().into_owned());
        let runner = std::thread::spawn(move || tx.send(run(&program, vec!["/c".into(), "exit 3".into()], &cwd, None)).unwrap());
        assert!(rx.recv_timeout(std::time::Duration::from_millis(500)).is_err(), "it ran beside the other run");
        drop(held);
        let r = rx.recv_timeout(std::time::Duration::from_secs(20)).expect("it didn't run once the other had ended").unwrap();
        assert_eq!(r.code, 3);
        runner.join().unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
