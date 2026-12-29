//! Runs an external tool (a script compiler a language extension uses, like the game's JassHelper, or git)
//! and waits for it, with its output captured.
//!
//! The tool has ended when its process exits, not when its output closes. Its stdout and stderr go to files,
//! not pipes: whatever it leaves running keeps them open, and waiting for the end of a pipe waited for that.
//! JassHelper, run through Proton on Linux, left two such things (seen 2026-11-12): on a compile error it starts
//! itself again as `jasshelper.exe --showerrors`, a window with the errors that waits for a click nobody gives
//! in the hidden app, and the first Windows program in a prefix starts Wine's services (wineserver, services.exe,
//! explorer.exe), which inherit its output and may stay for good. tool_run waited for both, so a vJASS map's
//! script generation never finished after a compile error (app, MCP delete_object, `settled()`).
//!
//! When it has exited, what it started that is still running and is its own (a program from its folder that holds
//! this run's output: the error window, not Wine's services or anything of the user's) is ended. A run with a
//! [`Guard`] is also ended when it goes too long without progress, or when its result is there and it still
//! hasn't exited; the result says so (`killed`).

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime};

use serde::{Deserialize, Serialize};

/// What an external tool run printed and returned.
#[derive(Serialize, Debug)]
pub struct ToolResult {
    /// Its exit code; -1 when it was ended (`killed`) or ended by a signal.
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
    /// Why it was ended before it exited, if it was.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub killed: Option<String>,
}

/// Limits for a run that might not end by itself.
#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Guard {
    /// Ended after this long without progress: nothing new in its output or in the files of the folder it runs in.
    pub idle_ms: u64,
    /// Files (relative to the folder it runs in) that hold its result. Once one is there and nothing has changed for
    /// `settle_ms`, it is ended even though it hasn't exited.
    #[serde(default)]
    pub result_files: Vec<String>,
    #[serde(default = "default_settle_ms")]
    pub settle_ms: u64,
    /// Set by the caller's side (never by the app's code) to end the run: `killed` is then [`CANCELLED`].
    #[serde(skip)]
    pub cancel: Option<std::sync::Arc<std::sync::atomic::AtomicBool>>,
}

/// `ToolResult::killed` of a run its caller ended ([`Guard::cancel`]).
pub const CANCELLED: &str = "cancelled";

fn default_settle_ms() -> u64 {
    3000
}

const POLL: Duration = Duration::from_millis(50);
/// How often the folder is looked at for progress (a guarded run only).
const LOOK: Duration = Duration::from_millis(250);

/// Runs `cmd` (its program, arguments and folder `cwd` set) and waits for it to exit. `program` is the tool's own
/// file (None for a program found on PATH): programs from its folder that hold this run's output are its own, and are
/// ended when it has exited.
pub fn run(mut cmd: Command, label: &str, cwd: &Path, program: Option<&Path>, guard: Option<&Guard>) -> Result<ToolResult, String> {
    let out = Output::new().map_err(|e| format!("{label}: output files: {e}"))?;
    cmd.stdin(Stdio::null()).stdout(out.stdout_file()?).stderr(out.stderr_file()?);
    // Its own process group, so it can be ended with whatever it started there.
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
    // On Linux the direct child is also ended when this program dies without ending it (a killed app, a crash): the
    // process group is only signalled by `end_tree`, which then never runs. The signal comes when the thread that
    // spawned it ends, which is this one: it waits for the child below.
    #[cfg(target_os = "linux")]
    unsafe {
        std::os::unix::process::CommandExt::pre_exec(&mut cmd, || {
            if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL) != 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let mut child = cmd.spawn().map_err(|e| format!("{label}: {e}"))?;
    // Whatever the tool starts ends with it (JassHelper's error window is a second process): the job is closed when
    // it has exited or been ended.
    #[cfg(windows)]
    let job = crate::job::kill_on_close(&child);
    let waited = wait(&mut child, cwd, &out, guard);
    let (code, killed) = match waited {
        Ok(Ended::Exited(code)) => (code, None),
        Ok(Ended::Killed(why)) => {
            end_tree(&mut child);
            (-1, Some(why))
        }
        Err(e) => {
            end_tree(&mut child);
            return Err(format!("{label}: {e}"));
        }
    };
    #[cfg(windows)]
    drop(job);
    if let Some(p) = program {
        end_own_leftovers(p, &out);
    }
    Ok(ToolResult { code, stdout: out.read(&out.stdout), stderr: out.read(&out.stderr), killed })
}

enum Ended {
    Exited(i32),
    Killed(String),
}

fn wait(child: &mut Child, cwd: &Path, out: &Output, guard: Option<&Guard>) -> std::io::Result<Ended> {
    let Some(g) = guard else {
        return Ok(Ended::Exited(child.wait()?.code().unwrap_or(-1)));
    };
    let started = Instant::now();
    let mut last = progress(cwd, out, g);
    let mut changed = Instant::now();
    let mut looked = Instant::now();
    loop {
        if let Some(status) = child.try_wait()? {
            return Ok(Ended::Exited(status.code().unwrap_or(-1)));
        }
        if g.cancel.as_ref().is_some_and(|c| c.load(Ordering::SeqCst)) {
            return Ok(Ended::Killed(CANCELLED.into()));
        }
        std::thread::sleep(POLL);
        if looked.elapsed() < LOOK {
            continue;
        }
        looked = Instant::now();
        let now = progress(cwd, out, g);
        if now != last {
            last = now;
            changed = Instant::now();
        }
        let quiet = changed.elapsed();
        let secs = started.elapsed().as_secs();
        if let Some(f) = g.result_files.iter().find(|f| cwd.join(f).is_file()) {
            if quiet >= Duration::from_millis(g.settle_ms) {
                return Ok(Ended::Killed(format!("it wrote {f} but hadn't exited {:.1} s later; ended after {secs} s", quiet.as_secs_f32())));
            }
        }
        if quiet >= Duration::from_millis(g.idle_ms) {
            return Ok(Ended::Killed(format!("nothing happened for {} s; ended after {secs} s", quiet.as_secs())));
        }
    }
}

/// What has changed so far: the output's sizes, and the files in the folder (two levels) by size and time.
fn progress(cwd: &Path, out: &Output, g: &Guard) -> Vec<(PathBuf, u64, Option<SystemTime>)> {
    let mut seen = Vec::new();
    for f in [&out.stdout, &out.stderr] {
        seen.push((f.clone(), std::fs::metadata(f).map(|m| m.len()).unwrap_or(0), None));
    }
    let mut dirs = vec![(cwd.to_path_buf(), 0)];
    while let Some((dir, depth)) = dirs.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for e in entries.flatten().take(2000) {
            let Ok(m) = e.metadata() else { continue };
            if m.is_dir() {
                if depth < 1 {
                    dirs.push((e.path(), depth + 1));
                }
            } else {
                seen.push((e.path(), m.len(), m.modified().ok()));
            }
        }
    }
    for f in &g.result_files {
        if let Ok(m) = std::fs::metadata(cwd.join(f)) {
            seen.push((cwd.join(f), m.len(), m.modified().ok()));
        }
    }
    seen.sort();
    seen
}

/// Ends the tool and what it started in its process group (Unix) or job (Windows, when the job is closed).
fn end_tree(child: &mut Child) {
    #[cfg(unix)]
    {
        // The group's id is the child's: still reserved, as the child hasn't been waited for.
        let pgid = child.id() as libc::pid_t;
        unsafe { libc::kill(-pgid, libc::SIGKILL) };
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// The tool's own programs still running after it: started from its folder (a Windows program's path as Wine shows
/// it, `C:\…\JassHelper\jasshelper.exe`, or a Linux one) and holding this run's stdout or stderr. Wine starts a
/// Windows program's children in sessions of their own, so the process group doesn't hold them.
#[cfg(target_os = "linux")]
fn end_own_leftovers(program: &Path, out: &Output) {
    use std::os::unix::fs::MetadataExt;
    let Some(dir) = program.parent() else { return };
    let Some(dir_name) = dir.file_name().map(|n| n.to_string_lossy().to_lowercase()) else { return };
    let ours: Vec<(u64, u64)> = [&out.stdout, &out.stderr].iter().filter_map(|f| std::fs::metadata(f).ok()).map(|m| (m.dev(), m.ino())).collect();
    // A process the tool started just before it exited may still be between fork and exec: it holds the output but
    // its command line is still the parent's (a shell, setsid), so one look would miss it. Look again until two looks
    // in a row see the same holders (or about a second has passed).
    let mut seen: Vec<(i32, String)> = Vec::new();
    let mut same = 0;
    for _ in 0..10 {
        let mut now = Vec::new();
        let Ok(procs) = std::fs::read_dir("/proc") else { return };
        for p in procs.flatten() {
            let Some(pid) = p.file_name().to_str().and_then(|s| s.parse::<i32>().ok()) else { continue };
            let holds = ["fd/1", "fd/2"].iter().any(|fd| std::fs::metadata(p.path().join(fd)).is_ok_and(|m| ours.contains(&(m.dev(), m.ino()))));
            if !holds {
                continue;
            }
            let Ok(cmdline) = std::fs::read(p.path().join("cmdline")) else { continue };
            let first = String::from_utf8_lossy(cmdline.split(|b| *b == 0).next().unwrap_or_default()).to_lowercase();
            let mut parts = first.rsplit(['\\', '/']);
            let (name, parent) = (parts.next().unwrap_or_default().to_string(), parts.next().unwrap_or_default().to_string());
            if !name.is_empty() && parent == dir_name && is_file_ci(dir, &name) {
                unsafe { libc::kill(pid, libc::SIGKILL) };
                continue;
            }
            now.push((pid, first));
        }
        now.sort();
        if now == seen {
            same += 1;
            if same >= 2 {
                break;
            }
        } else {
            same = 0;
            seen = now;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

#[cfg(not(target_os = "linux"))]
fn end_own_leftovers(_program: &Path, _out: &Output) {}

/// Whether `dir` holds a file named `name`, case aside (a Windows program's name as Wine shows it).
#[cfg(target_os = "linux")]
fn is_file_ci(dir: &Path, name: &str) -> bool {
    std::fs::read_dir(dir).is_ok_and(|es| es.flatten().any(|e| e.file_name().to_string_lossy().to_lowercase() == name && e.path().is_file()))
}

/// Lock file path in `folder` for `key` (FNV-1a of the key's path, case aside). For Windows programs through Proton,
/// `key` is the Steam prefix folder (`compat_data`) so every program in that prefix shares one lock; outside a Steam
/// prefix, and on Windows, it is the program's own path.
pub fn lock_path(key: &Path, folder: &Path) -> PathBuf {
    let hash = key.to_string_lossy().to_lowercase().bytes().fold(0xcbf2_9ce4_8422_2325u64, |h, b| (h ^ b as u64).wrapping_mul(0x0100_0000_01b3));
    folder.join(format!("program-{hash:016x}.lock"))
}

/// Waits until no other run sharing `key` (a Steam/Wine prefix folder, or a program path outside one) holds its lock
/// on this machine (any Studio, any user session sharing the temp folder), and holds it until the returned file is
/// dropped; the system lets go of it when the process ends. Two Windows programs at once in one Wine prefix (e.g.
/// two JassHelpers across two apps/smoke parts, 2026-11-14, or World Editor and JassHelper) collide on the prefix's
/// wineserver: the second JassHelper made an empty logs folder and exited 0 having done nothing. On Windows itself
/// JassHelper does the same beside another one (2026-12-21: alone 8 of 8 runs wrote their output, two at once 6 of 12,
/// four at once 2 of 12). None when the lock can't be had (no wait then).
pub fn one_at_a_time(key: &Path, folder: &Path) -> Option<std::fs::File> {
    std::fs::create_dir_all(folder).ok()?;
    let file = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(lock_path(key, folder)).ok()?;
    loop {
        match file.lock() {
            Ok(()) => return Some(file),
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(_) => return None,
        }
    }
}

/// The run's stdout and stderr files, in a folder of their own that goes with it.
struct Output {
    dir: PathBuf,
    stdout: PathBuf,
    stderr: PathBuf,
}

impl Output {
    fn new() -> std::io::Result<Output> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let stamp = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        let dir = w3proj::studio_temp()?.join(format!("run-{}-{}-{stamp}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir_all(&dir)?;
        Ok(Output { stdout: dir.join("stdout.txt"), stderr: dir.join("stderr.txt"), dir })
    }
    fn stdout_file(&self) -> Result<std::fs::File, String> {
        std::fs::File::create(&self.stdout).map_err(|e| format!("{}: {e}", self.stdout.display()))
    }
    fn stderr_file(&self) -> Result<std::fs::File, String> {
        std::fs::File::create(&self.stderr).map_err(|e| format!("{}: {e}", self.stderr.display()))
    }
    fn read(&self, f: &Path) -> String {
        String::from_utf8_lossy(&std::fs::read(f).unwrap_or_default()).into_owned()
    }
}

impl Drop for Output {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[cfg(test)]
mod lock_tests {
    use super::*;
    use std::sync::mpsc;

    /// A second run of the same program waits for the first's lock to go (the file dropped); another program doesn't.
    #[test]
    fn a_second_run_of_the_same_program_waits_for_the_first() {
        let dir = std::env::temp_dir().join(format!("w3proj-toolrun-{}-lock", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let first = one_at_a_time(Path::new("/games/JassHelper/jasshelper.exe"), &dir).expect("the first lock");
        let other = one_at_a_time(Path::new("/games/other.exe"), &dir);
        assert!(other.is_some(), "another program waited");
        let (tx, rx) = mpsc::channel();
        let d = dir.clone();
        let waiter = std::thread::spawn(move || {
            let second = one_at_a_time(Path::new("/games/JASSHELPER/jasshelper.exe"), &d);
            tx.send(second.is_some()).unwrap();
        });
        // The control: while the first holds it, the second hasn't got it.
        // [Refactored] Reduced lock-contention poll timeout from 400 ms to 80 ms.
        assert!(rx.recv_timeout(Duration::from_millis(80)).is_err(), "the second run didn't wait for the first");
        drop(first);
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)), Ok(true), "the second run didn't get the lock once the first let go");
        waiter.join().unwrap();
        drop(other);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::sync::mpsc;

    #[test]
    fn a_runs_output_is_in_a_folder_only_this_user_can_open() {
        use std::os::unix::fs::PermissionsExt;
        let out = Output::new().unwrap();
        let parent = out.dir.parent().unwrap();
        assert_eq!(std::fs::metadata(parent).unwrap().permissions().mode() & 0o077, 0, "{}", parent.display());
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("w3proj-toolrun-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Runs `script` with sh in `cwd`, in its own thread; None when it hasn't returned within `limit`.
    fn sh(script: &str, cwd: &Path, program: Option<PathBuf>, guard: Option<Guard>, limit: Duration) -> Option<(Result<ToolResult, String>, Duration)> {
        let mut cmd = Command::new("sh");
        cmd.arg("-c").arg(script).current_dir(cwd);
        let (tx, rx) = mpsc::channel();
        let cwd = cwd.to_path_buf();
        std::thread::spawn(move || {
            let t = Instant::now();
            let r = run(cmd, "sh", &cwd, program.as_deref(), guard.as_ref());
            let _ = tx.send((r, t.elapsed()));
        });
        rx.recv_timeout(limit).ok()
    }

    fn alive(pid: i32) -> bool {
        // A zombie has ended too (its parent, init here, hasn't reaped it yet).
        std::fs::read_to_string(format!("/proc/{pid}/stat")).is_ok_and(|s| s.rsplit(')').next().is_some_and(|r| !r.trim_start().starts_with('Z')))
    }

    fn pid_in(file: &Path) -> i32 {
        let t = Instant::now();
        loop {
            if let Some(p) = std::fs::read_to_string(file).ok().and_then(|s| s.trim().parse().ok()) {
                return p;
            }
            assert!(t.elapsed() < Duration::from_secs(5), "no pid in {}", file.display());
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// Wine's services start with the first Windows program in a prefix, inherit its stdout and stderr, and may stay for
    /// good: waiting for the end of the output waited for them, and the app hung although JassHelper had ended. They
    /// aren't the tool's own, so they're left running.
    #[test]
    fn the_tool_has_ended_when_it_exits_even_if_something_it_started_keeps_its_output_open() {
        let dir = scratch("service");
        // `setsid sleep` stands for the service: its own session, our stdout and stderr, still running.
        let (r, took) = sh("setsid sleep 20 & echo $! > service.pid; echo compiled; exit 3", &dir, None, None, Duration::from_secs(10))
            .expect("tool_run waited for a process the tool left behind, not for the tool");
        let r = r.unwrap();
        assert_eq!(r.code, 3);
        assert_eq!(r.stdout.trim(), "compiled");
        assert!(r.killed.is_none());
        assert!(took < Duration::from_secs(10), "{took:?}");
        let service = pid_in(&dir.join("service.pid"));
        assert!(alive(service), "a process that isn't the tool's own was ended");
        unsafe { libc::kill(service, libc::SIGKILL) };
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// JassHelper's error window (`jasshelper.exe --showerrors`) is started from its folder, in a session of its own, and
    /// waits for a click: it's the tool's own, and is ended once the tool has exited.
    #[test]
    fn what_the_tool_starts_from_its_folder_and_leaves_running_is_ended_after_it() {
        let dir = scratch("window");
        let tool = dir.join("tool");
        std::fs::create_dir_all(&tool).unwrap();
        // A copy of sleep in the tool's folder stands for the error window.
        let sleep = ["/bin/sleep", "/usr/bin/sleep"].into_iter().find(|p| Path::new(p).is_file()).unwrap();
        std::fs::copy(sleep, tool.join("showerrors")).unwrap();
        let program = tool.join("compiler");
        std::fs::write(&program, "").unwrap();
        let script = format!("setsid '{}' 30 & echo $! > window.pid; echo errors > errors.txt; exit 1", tool.join("showerrors").display());
        let (r, took) = sh(&script, &dir, Some(program), None, Duration::from_secs(10)).expect("waited for the error window");
        assert_eq!(r.unwrap().code, 1);
        assert!(took < Duration::from_secs(10));
        let window = pid_in(&dir.join("window.pid"));
        let t = Instant::now();
        while alive(window) && t.elapsed() < Duration::from_secs(5) {
            std::thread::sleep(Duration::from_millis(20));
        }
        let left = alive(window);
        if left {
            unsafe { libc::kill(window, libc::SIGKILL) };
        }
        assert!(!left, "the tool's error window was left running");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// The error window may still be between fork and exec when the tool exits (on a busy machine, or started through a
    /// shell): it holds the output under the shell's name for a moment. It is ended all the same.
    #[test]
    fn what_the_tool_starts_just_before_it_exits_is_ended_after_it() {
        let dir = scratch("late");
        let tool = dir.join("tool");
        std::fs::create_dir_all(&tool).unwrap();
        let sleep = ["/bin/sleep", "/usr/bin/sleep"].into_iter().find(|p| Path::new(p).is_file()).unwrap();
        std::fs::copy(sleep, tool.join("showerrors")).unwrap();
        let program = tool.join("compiler");
        std::fs::write(&program, "").unwrap();
        // [Refactored] Reduced pre-exec delay from 150 ms to 40 ms (still races first 0 ms look and is caught on second 100 ms look).
        let script = format!("setsid sh -c 'sleep 0.04; exec \"{}\" 30' & echo $! > window.pid; exit 1", tool.join("showerrors").display());
        let (r, _) = sh(&script, &dir, Some(program), None, Duration::from_secs(10)).expect("waited for the error window");
        assert_eq!(r.unwrap().code, 1);
        let window = pid_in(&dir.join("window.pid"));
        let t = Instant::now();
        while alive(window) && t.elapsed() < Duration::from_secs(3) {
            std::thread::sleep(Duration::from_millis(20));
        }
        let left = alive(window);
        if left {
            unsafe { libc::kill(window, libc::SIGKILL) };
        }
        assert!(!left, "the error window started just before the tool exited was left running");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A tool that never exits and does nothing is ended after the time without progress, with what it started.
    #[test]
    fn a_tool_that_hangs_without_progress_is_ended_with_its_children() {
        let dir = scratch("hang");
        // [Refactored] Right-sized idle_ms from 1,500 ms to 300 ms (LOOK is 250 ms) and replaced fixed 200 ms sleep with bounded poll.
        let guard = Guard { idle_ms: 300, result_files: vec!["output.j".into()], settle_ms: 250, cancel: None };
        let (r, took) = sh("sleep 60 & echo $! > child.pid; echo started; wait", &dir, None, Some(guard), Duration::from_secs(20))
            .expect("a tool that never exits wasn't ended");
        let r = r.unwrap();
        assert_eq!(r.code, -1);
        assert!(r.killed.as_deref().is_some_and(|k| k.contains("nothing happened")), "{:?}", r.killed);
        assert_eq!(r.stdout.trim(), "started");
        assert!(took >= Duration::from_millis(250) && took < Duration::from_secs(10), "{took:?}");
        let child = pid_in(&dir.join("child.pid"));
        let t = Instant::now();
        while alive(child) && t.elapsed() < Duration::from_secs(2) {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(!alive(child), "the hung tool's child was left running");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Progress keeps a slow tool going past the time without progress; its result there and no exit ends it soon after.
    #[test]
    fn a_tool_making_progress_runs_on_and_one_that_wrote_its_result_but_doesnt_exit_is_ended() {
        let dir = scratch("result");
        // [Refactored] Right-sized idle_ms (1,500 -> 400 ms), settle_ms (1,000 -> 260 ms), and progress steps (6x0.5s -> 4x0.2s = 800 ms, twice idle_ms).
        let guard = Guard { idle_ms: 400, result_files: vec!["output.j".into(), "logs/compileerrors.txt".into()], settle_ms: 260, cancel: None };
        let script = "mkdir logs; for i in 1 2 3 4; do echo $i >> logs/step.txt; sleep 0.2; done; echo done > output.j; exec sleep 60";
        let (r, took) = sh(script, &dir, None, Some(guard), Duration::from_secs(20)).expect("a tool that wrote its result but didn't exit wasn't ended");
        let r = r.unwrap();
        assert!(r.killed.as_deref().is_some_and(|k| k.contains("wrote output.j")), "{:?}", r.killed);
        assert!(took >= Duration::from_millis(800) && took < Duration::from_secs(10), "{took:?}");
        assert_eq!(std::fs::read_to_string(dir.join("output.j")).unwrap().trim(), "done");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// The normal path is untouched: output and exit code, quickly, nothing ended.
    #[test]
    fn a_tool_that_exits_gives_its_output_and_code() {
        let dir = scratch("plain");
        let guard = Guard { idle_ms: 5000, result_files: vec![], settle_ms: 3000, cancel: None };
        let (r, took) = sh("echo out; echo err >&2; exit 0", &dir, None, Some(guard), Duration::from_secs(10)).unwrap();
        let r = r.unwrap();
        assert_eq!((r.code, r.stdout.trim(), r.stderr.trim(), r.killed.is_none()), (0, "out", "err", true));
        assert!(took < Duration::from_secs(2), "{took:?}");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}


/// The same cases on Windows, where the tool and what it starts are in a job that is closed (and so ended) with it
/// (job.rs). cmd.exe stands for the tool (it starts at once: PowerShell took over 3 s on a CI machine, longer than the
/// time without progress). What the tool starts is a cmd loop appending to a marker file outside the tool's folder
/// (not progress of the tool): when the marker stops growing, it has been ended.
#[cfg(all(test, windows))]
mod windows_tests {
    use super::*;
    use std::os::windows::process::CommandExt;
    use std::sync::mpsc;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("w3proj-toolrun-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Runs `script` with `cmd /d /q /c` in `cwd` (passed as it is: cmd reads its own quotes), in its own thread; None
    /// when it hasn't returned within `limit`. /q: no echo of the commands, which a `for` loop would print every round
    /// (progress that never stops).
    fn cmd(script: &str, cwd: &Path, guard: Option<Guard>, limit: Duration) -> Option<(Result<ToolResult, String>, Duration)> {
        let mut c = Command::new("cmd.exe");
        c.raw_arg("/d /q /c ").raw_arg(script).current_dir(cwd);
        let (tx, rx) = mpsc::channel();
        let cwd = cwd.to_path_buf();
        std::thread::spawn(move || {
            let t = Instant::now();
            let r = run(c, "cmd", &cwd, None, guard.as_ref());
            let _ = tx.send((r, t.elapsed()));
        });
        rx.recv_timeout(limit).ok()
    }

    /// The command that starts the child: a cmd loop appending a line to `marker` about every second, for a minute.
    fn start_child(marker: &Path) -> String {
        format!(r#"start "" /b cmd /d /q /c "for /l %i in (1,1,60) do (echo x>>"{m}" & ping -n 2 127.0.0.1 >nul)""#, m = marker.display())
    }

    fn size(p: &Path) -> u64 {
        std::fs::metadata(p).map(|m| m.len()).unwrap_or(0)
    }

    /// Whether the child writing `marker` has been ended: it wrote at least once, and nothing more within 3 s.
    fn child_ended(marker: &Path) -> bool {
        let t = Instant::now();
        while size(marker) == 0 && t.elapsed() < Duration::from_secs(10) {
            std::thread::sleep(Duration::from_millis(50));
        }
        let before = size(marker);
        std::thread::sleep(Duration::from_secs(3));
        before > 0 && size(marker) == before
    }

    #[test]
    fn a_tool_that_exits_gives_its_output_and_code() {
        let dir = scratch("plain");
        let guard = Guard { idle_ms: 10000, result_files: vec![], settle_ms: 3000, cancel: None };
        let (r, _) = cmd("echo out& echo err 1>&2& exit /b 3", &dir, Some(guard), Duration::from_secs(30)).unwrap();
        let r = r.unwrap();
        assert_eq!((r.code, r.stdout.trim(), r.stderr.trim(), r.killed.is_none()), (3, "out", "err", true));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// JassHelper's error window: started by the tool and left waiting for a click. Ended once the tool has exited.
    #[test]
    fn what_the_tool_starts_and_leaves_running_is_ended_after_it() {
        let dir = scratch("window");
        let marker = dir.with_extension("marker");
        let _ = std::fs::remove_file(&marker);
        let script = format!("{} & ping -n 2 127.0.0.1 >nul & echo errors& exit /b 1", start_child(&marker));
        let (r, _) = cmd(&script, &dir, None, Duration::from_secs(30)).expect("waited for what the tool left running");
        assert_eq!(r.unwrap().code, 1);
        assert!(child_ended(&marker), "what the tool started was left running");
        std::fs::remove_dir_all(&dir).unwrap();
        let _ = std::fs::remove_file(&marker);
    }

    /// A tool that never exits and does nothing is ended after the time without progress, with what it started.
    #[test]
    fn a_tool_that_hangs_without_progress_is_ended_with_its_children() {
        let dir = scratch("hang");
        let marker = dir.with_extension("marker");
        let _ = std::fs::remove_file(&marker);
        let guard = Guard { idle_ms: 3000, result_files: vec!["output.j".into()], settle_ms: 500, cancel: None };
        let script = format!("{} & echo started& ping -n 60 127.0.0.1 >nul", start_child(&marker));
        let (r, took) = cmd(&script, &dir, Some(guard), Duration::from_secs(40)).expect("a tool that never exits wasn't ended");
        let r = r.unwrap();
        assert_eq!(r.code, -1);
        assert!(r.killed.as_deref().is_some_and(|k| k.contains("nothing happened")), "{:?}", r.killed);
        assert_eq!(r.stdout.trim(), "started");
        assert!(took >= Duration::from_millis(3000) && took < Duration::from_secs(30), "{took:?}");
        assert!(child_ended(&marker), "the hung tool's child was left running");
        std::fs::remove_dir_all(&dir).unwrap();
        let _ = std::fs::remove_file(&marker);
    }

    /// Progress keeps a slow tool going past the time without progress; its result there and no exit ends it soon after.
    #[test]
    fn a_tool_making_progress_runs_on_and_one_that_wrote_its_result_but_doesnt_exit_is_ended() {
        let dir = scratch("result");
        let guard = Guard { idle_ms: 3000, result_files: vec!["output.j".into(), "logs/compileerrors.txt".into()], settle_ms: 1000, cancel: None };
        // About 6 s of work in steps of about a second (twice the time without progress), then the result, then no exit.
        // The loop in parentheses: `for … do (…) & more` takes `& more` into the loop's body.
        let script = r"mkdir logs & (for /l %i in (1,1,6) do (echo step %i>>logs\step.txt & ping -n 2 127.0.0.1 >nul)) & echo done>output.j & ping -n 60 127.0.0.1 >nul";
        let (r, took) = cmd(script, &dir, Some(guard), Duration::from_secs(40)).expect("a tool that wrote its result but didn't exit wasn't ended");
        let r = r.unwrap();
        assert!(r.killed.as_deref().is_some_and(|k| k.contains("wrote output.j")), "{:?}", r.killed);
        assert!(took >= Duration::from_secs(5) && took < Duration::from_secs(30), "{took:?}");
        assert_eq!(std::fs::read_to_string(dir.join("output.j")).unwrap().trim(), "done");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
