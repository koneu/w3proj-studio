//! What the whole app takes of the computer's memory: this process and the processes it started (the web view's), for the
//! terrain view's "Show FPS" overlay. Only the app's own descendants count, never another program or another Studio.
//!
//! Linux: `/proc/<pid>/stat` gives each process's parent, `/proc/<pid>/status` its `RssAnon` (private memory) and
//! `RssShmem` (shared memory). The private parts are summed; the shared parts are counted once, as the largest of them
//! (the web process and the app map the same segments, so adding them would count one page twice; the largest is a lower
//! bound of their union, the sum an upper one). File-backed pages (`RssFile`: the program and its libraries) are left out.
//! `smaps` would be exact but takes seconds on a process of many GB.
//! Windows: a process snapshot gives the parents, `PrivateUsage` of each process its private bytes.

use std::collections::{HashMap, HashSet};

/// One process's numbers, in bytes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Proc {
    pub pid: u32,
    pub ppid: u32,
    /// Private memory.
    pub private: u64,
    /// Shared memory (counted once over the tree, as the largest).
    pub shared: u64,
}

/// The memory of `root` and everything below it in `procs`: private parts added, the shared part once as the largest.
/// A parent loop (a reused pid) can't make it run on: each process counts once.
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
        if let Some(p) = by_pid.get(&pid) {
            private = private.saturating_add(p.private);
            shared = shared.max(p.shared);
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
        out.push(Proc { pid, ppid, private, shared });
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
                    out.push(Proc { pid, ppid, private: counters.PrivateUsage as u64, shared: 0 });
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

    fn p(pid: u32, ppid: u32, private: u64, shared: u64) -> Proc {
        Proc { pid, ppid, private, shared }
    }

    #[test]
    fn the_tree_counts_the_app_and_its_descendants_only() {
        let procs = [p(1, 0, 1000, 0), p(10, 1, 100, 50), p(11, 10, 10, 70), p(12, 10, 1, 60), p(20, 1, 5000, 5000), p(30, 99, 7, 7)];
        // 10 is the app: itself, 11 and 12; private added, shared once (the largest, 70). 1, 20 and 30 aren't below it.
        assert_eq!(tree_total(&procs, 10), 100 + 10 + 1 + 70);
        // Control: from 1, the neighbour 20 counts too.
        assert_eq!(tree_total(&procs, 1), 1000 + 100 + 10 + 1 + 5000 + 5000);
    }

    #[test]
    fn a_parent_loop_counts_each_process_once() {
        let procs = [p(1, 2, 10, 0), p(2, 1, 20, 0)];
        assert_eq!(tree_total(&procs, 1), 30);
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
    fn this_test_process_and_a_child_are_counted() {
        let mut child = std::process::Command::new("sleep").arg("5").spawn().unwrap();
        let all = processes();
        let me = std::process::id();
        let mine = all.iter().find(|p| p.pid == me).expect("this process is listed");
        assert!(mine.private > 0);
        let kid = all.iter().find(|p| p.pid == child.id()).expect("the child is listed");
        assert_eq!(kid.ppid, me);
        assert!(tree_total(&all, me) >= mine.private + kid.private);
        child.kill().unwrap();
        let _ = child.wait();
    }
}
