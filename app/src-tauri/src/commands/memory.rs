//! What the whole app takes of the computer's memory: this process and its web view's processes, for the terrain view's
//! "Show FPS" overlay. Of the app's descendants only the web view's count (by process name), reached directly or through
//! a sandbox helper (bwrap); a game, JassHelper, git or any other program the app started is not counted, nor is anything
//! below it, and never another program or another Studio.
//!
//! Linux: `/proc/<pid>/stat` gives each process's parent, `/proc/<pid>/status` its `RssAnon` (private memory) and
//! `RssShmem` (shared memory). The private parts are summed; the shared parts are counted once, as the largest of them
//! (the web process and the app map the same segments, so adding them would count one page twice; the largest is a lower
//! bound of their union, the sum an upper one). File-backed pages (`RssFile`: the program and its libraries) are left out.
//! `smaps` would be exact but takes seconds on a process of many GB.
//! Windows: a process snapshot gives the parents, `PrivateUsage` of each process its private bytes.

use std::collections::{HashMap, HashSet};

/// One process's numbers, in bytes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Proc {
    pub pid: u32,
    /// The executable's name: on Linux the kernel's (at most 15 characters), on Windows the file name.
    pub name: String,
    pub ppid: u32,
    /// Private memory.
    pub private: u64,
    /// Shared memory (counted once over the tree, as the largest).
    pub shared: u64,
}

/// The web view's own processes: WebKitGTK's (Linux cuts a name to 15 characters) and WebView2's (Windows).
pub(crate) fn is_web_process(name: &str) -> bool {
    const LINUX: [&str; 3] = ["WebKitWebProcess", "WebKitNetworkProcess", "WebKitGPUProcess"];
    LINUX.iter().any(|full| name == *full || name == full.chars().take(15).collect::<String>()) || name.eq_ignore_ascii_case("msedgewebview2.exe")
}

/// A sandbox helper the web view's processes may be started through; it isn't counted, but what is below it is looked at.
fn is_sandbox_helper(name: &str) -> bool {
    matches!(name, "bwrap" | "xdg-dbus-proxy")
}

/// The memory of `root` and its web view's processes in `procs`: private parts added, the shared part once as the largest.
/// Only web processes are counted and only web processes and sandbox helpers are looked below, so a game the app started
/// (and what it started) is left out. A parent loop (a reused pid) can't make it run on: each process counts once.
pub(crate) fn tree_total(procs: &[Proc], root: u32) -> u64 {
    let mut children: HashMap<u32, Vec<&Proc>> = HashMap::new();
    for p in procs {
        children.entry(p.ppid).or_default().push(p);
    }
    let by_pid: HashMap<u32, &Proc> = procs.iter().map(|p| (p.pid, p)).collect();
    let mut seen = HashSet::new();
    let mut stack = vec![root];
    let (mut private, mut shared) = (0u64, 0u64);
    while let Some(pid) = stack.pop() {
        if !seen.insert(pid) {
            continue;
        }
        let Some(p) = by_pid.get(&pid) else { continue };
        if pid == root || is_web_process(&p.name) {
            private = private.saturating_add(p.private);
            shared = shared.max(p.shared);
        } else if !is_sandbox_helper(&p.name) {
            continue;
        }
        for c in children.get(&pid).into_iter().flatten() {
            stack.push(c.pid);
        }
    }
    private.saturating_add(shared)
}

/// The parent pid out of a `/proc/<pid>/stat` line: the field after the state, which follows the command's closing
/// parenthesis (the command may hold spaces and parentheses itself).
#[cfg(any(target_os = "linux", test))]
pub(crate) fn parent_of_stat(stat: &str) -> Option<u32> {
    let rest = &stat[stat.rfind(')')? + 1..];
    rest.split_whitespace().nth(1)?.parse().ok()
}

/// The command name out of a `/proc/<pid>/stat` line: between the first `(` and the last `)`.
#[cfg(any(target_os = "linux", test))]
pub(crate) fn name_of_stat(stat: &str) -> Option<&str> {
    Some(&stat[stat.find('(')? + 1..stat.rfind(')')?])
}

/// A `kB` field of `/proc/<pid>/status` in bytes.
#[cfg(any(target_os = "linux", test))]
pub(crate) fn status_kb(status: &str, key: &str) -> Option<u64> {
    let line = status.lines().find_map(|l| l.strip_prefix(key)?.strip_prefix(':'))?;
    Some(line.split_whitespace().next()?.parse::<u64>().ok()?.saturating_mul(1024))
}

#[cfg(target_os = "linux")]
fn processes() -> Vec<Proc> {
    let Ok(dir) = std::fs::read_dir("/proc") else { return Vec::new() };
    let mut out = Vec::new();
    for entry in dir.flatten() {
        let Some(pid) = entry.file_name().to_str().and_then(|n| n.parse::<u32>().ok()) else { continue };
        // A process gone since the listing: skipped.
        let (Ok(stat), Ok(status)) = (std::fs::read_to_string(format!("/proc/{pid}/stat")), std::fs::read_to_string(format!("/proc/{pid}/status"))) else { continue };
        let Some(ppid) = parent_of_stat(&stat) else { continue };
        // A kernel thread has no RssAnon line.
        let private = status_kb(&status, "RssAnon").unwrap_or(0);
        let shared = status_kb(&status, "RssShmem").unwrap_or(0);
        let name = name_of_stat(&stat).unwrap_or_default().to_string();
        out.push(Proc { pid, name, ppid, private, shared });
    }
    out
}

#[cfg(windows)]
fn processes() -> Vec<Proc> {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
    use windows_sys::Win32::System::ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS_EX};
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};

    let mut out = Vec::new();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE {
            return out;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut more = Process32FirstW(snap, &mut entry) != 0;
        while more {
            let (pid, ppid) = (entry.th32ProcessID, entry.th32ParentProcessID);
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if !handle.is_null() {
                let mut counters: PROCESS_MEMORY_COUNTERS_EX = std::mem::zeroed();
                counters.cb = std::mem::size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32;
                if GetProcessMemoryInfo(handle, &mut counters as *mut _ as *mut _, counters.cb) != 0 {
                    // Private bytes; Windows has no shared part to take out once (a section is counted in the working set only).
                    let len = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
                    let name = String::from_utf16_lossy(&entry.szExeFile[..len]);
                    out.push(Proc { pid, name, ppid, private: counters.PrivateUsage as u64, shared: 0 });
                }
                CloseHandle(handle);
            }
            more = Process32NextW(snap, &mut entry) != 0;
        }
        CloseHandle(snap);
    }
    out
}

#[cfg(not(any(target_os = "linux", windows)))]
fn processes() -> Vec<Proc> {
    Vec::new()
}

/// Bytes of memory the app and its child processes use (on the blocking pool: listing the processes takes a few ms); an
/// error where the system can't tell (the page leaves the line out).
#[tauri::command]
pub(crate) async fn process_memory() -> backend::CmdResult<u64> {
    crate::blocking(|| {
        let all = processes();
        let me = std::process::id();
        if !all.iter().any(|p| p.pid == me) {
            return Err(backend::err("the process list doesn't hold this process"));
        }
        Ok(tree_total(&all, me))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(pid: u32, ppid: u32, name: &str, private: u64, shared: u64) -> Proc {
        Proc { pid, ppid, name: name.to_string(), private, shared }
    }

    #[test]
    fn the_tree_counts_the_app_and_its_web_processes_only() {
        let procs = [
            p(1, 0, "systemd", 1000, 0),
            p(10, 1, "w3proj-studio", 100, 50),
            p(11, 10, "WebKitWebProces", 10, 70),
            p(12, 10, "bwrap", 5000, 5000),
            p(13, 12, "WebKitNetworkPr", 1, 60),
            p(14, 13, "WebKitGPUProces", 2, 0),
            // A game started from the app, with a web process of its own below it: none of it counts.
            p(20, 10, "wine64-preloader", 7000, 7000),
            p(21, 20, "WebKitWebProces", 900, 0),
            p(30, 99, "WebKitWebProces", 7, 7),
        ];
        // The app, a web process, one below the bwrap helper (not the helper), and the network and GPU processes: private
        // added (100 + 10 + 1 + 2), the shared part once as the largest (70).
        assert_eq!(tree_total(&procs, 10), 100 + 10 + 1 + 2 + 70);
    }

    #[test]
    fn webview2_processes_count_by_file_name() {
        let procs = [p(10, 1, "Studio.exe", 100, 0), p(11, 10, "msedgewebview2.exe", 10, 0), p(12, 11, "MSEdgeWebView2.exe", 1, 0), p(13, 10, "Warcraft III.exe", 5000, 0)];
        assert_eq!(tree_total(&procs, 10), 111);
    }

    #[test]
    fn names_of_the_web_processes() {
        assert!(is_web_process("WebKitWebProces") && is_web_process("WebKitWebProcess") && is_web_process("WebKitGPUProces") && is_web_process("WebKitNetworkPr"));
        assert!(!is_web_process("WebKit") && !is_web_process("bwrap") && !is_web_process("JassHelper.exe"));
        assert_eq!(name_of_stat("12 (a b) c) S 1"), Some("a b) c"));
    }

    #[test]
    fn a_parent_loop_counts_each_process_once() {
        let procs = [p(1, 2, "bwrap", 10, 0), p(2, 1, "bwrap", 20, 0)];
        assert_eq!(tree_total(&procs, 1), 10);
    }

    #[test]
    fn stat_lines_with_odd_command_names() {
        assert_eq!(parent_of_stat("123 (bash) S 45 123 123 0 -1"), Some(45));
        assert_eq!(parent_of_stat("123 (a b) c) S 77 1 1"), Some(77));
        assert_eq!(parent_of_stat("garbage"), None);
    }

    #[test]
    fn status_fields_in_bytes() {
        let status = "Name:\tx\nRssAnon:\t   2048 kB\nRssFile:\t10 kB\nRssShmem:\t4 kB\n";
        assert_eq!(status_kb(status, "RssAnon"), Some(2048 * 1024));
        assert_eq!(status_kb(status, "RssShmem"), Some(4096));
        assert_eq!(status_kb(status, "VmSwap"), None);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn this_test_process_is_counted_and_a_program_it_started_is_not() {
        let mut child = std::process::Command::new("sleep").arg("5").spawn().unwrap();
        let all = processes();
        let me = std::process::id();
        let mine = all.iter().find(|p| p.pid == me).expect("this process is listed");
        assert!(mine.private > 0);
        let kid = all.iter().find(|p| p.pid == child.id()).expect("the child is listed");
        assert_eq!(kid.name, "sleep");
        assert_eq!(kid.ppid, me);
        // `sleep` is no web process: only this process counts (shared memory once, as the largest).
        assert_eq!(tree_total(&all, me), mine.private + mine.shared);
        child.kill().unwrap();
        let _ = child.wait();
    }
}
