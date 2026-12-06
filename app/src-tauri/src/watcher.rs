//! The live watcher on the open project folder: a change made by something else while Studio has the focus (git
//! checkout, another editor, an AI tool writing files) is reported as `w3://project-changed` once the writes have
//! settled. The app then runs the same check it runs when the window gets the focus back (what is Studio's own write
//! it tells apart there), so this only says "look now". Where a watcher can't be made the app keeps the focus check.

use std::collections::BTreeSet;
use std::path::{Component, Path, PathBuf};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use notify::event::ModifyKind;
use notify::{recommended_watcher, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use tauri::{AppHandle, Emitter, State};

/// Folders of the project that are Studio's output or somebody else's bookkeeping: their changes aren't the map's.
const IGNORED_TOP: &[&str] = &["build", ".git", "target", "node_modules"];

/// Whether a path below the project folder is left out (its first folder is one of `IGNORED_TOP`, any case).
pub fn ignored(root: &Path, path: &Path) -> bool {
    let Ok(rel) = path.strip_prefix(root) else { return false };
    match rel.components().next() {
        Some(Component::Normal(first)) => {
            let first = first.to_string_lossy().to_lowercase();
            IGNORED_TOP.contains(&first.as_str())
        }
        _ => false,
    }
}

/// Waits for a burst of changes to end: due once `quiet` has passed since the last one, or `max` since the first
/// (a steady stream of writes is reported anyway).
pub struct Debounce {
    quiet: Duration,
    max: Duration,
    first: Option<Instant>,
    last: Option<Instant>,
}

impl Debounce {
    pub fn new(quiet: Duration, max: Duration) -> Self {
        Debounce { quiet, max, first: None, last: None }
    }
    pub fn note(&mut self, now: Instant) {
        self.first.get_or_insert(now);
        self.last = Some(now);
    }
    /// How long until the report is due (None: nothing waits).
    pub fn wait(&self, now: Instant) -> Option<Duration> {
        let (first, last) = (self.first?, self.last?);
        let due = (last + self.quiet).min(first + self.max);
        Some(due.saturating_duration_since(now))
    }
    /// True once, when the report is due; starts the next burst.
    pub fn take(&mut self, now: Instant) -> bool {
        match self.wait(now) {
            Some(d) if d.is_zero() => {
                self.first = None;
                self.last = None;
                true
            }
            _ => false,
        }
    }
}

/// Most paths one report names; a burst with more (a git checkout) is reported as "everything may have changed".
const MAX_PATHS: usize = 1000;

/// What changed since the last report: the paths the watcher saw (below the root, not ignored, no temporary file of
/// a save in progress), or "all" (too many, a directory made or moved, the system lost events).
#[derive(Default, Debug, PartialEq)]
pub struct Changes {
    paths: BTreeSet<String>,
    all: bool,
}

impl Changes {
    pub fn all(&mut self) {
        self.all = true;
        self.paths.clear();
    }
    /// Notes the paths of one event; `dir`: whether a path is a folder that exists now. `structural`: the event made,
    /// removed or renamed something (a folder's own "modified" is no change of a file: Windows says it for each save).
    pub fn note(&mut self, root: &Path, paths: &[PathBuf], structural: bool, dir: impl Fn(&Path) -> bool) {
        if self.all {
            return;
        }
        for p in paths {
            if ignored(root, p) || !within(root, p) || p.file_name().is_some_and(|n| is_noise(&n.to_string_lossy())) {
                continue;
            }
            // A folder made or moved in: files in it may have been there before it was watched, the list is read again.
            if dir(p) {
                if structural {
                    return self.all();
                }
                continue;
            }
            self.paths.insert(p.to_string_lossy().into_owned());
            if self.paths.len() > MAX_PATHS {
                return self.all();
            }
        }
    }
    pub fn is_empty(&self) -> bool {
        !self.all && self.paths.is_empty()
    }
    /// The report's `paths`: null for "all".
    pub fn take(&mut self) -> Option<Vec<String>> {
        let c = std::mem::take(self);
        if c.all { None } else { Some(c.paths.into_iter().collect()) }
    }
}

fn within(root: &Path, path: &Path) -> bool {
    path.strip_prefix(root).is_ok_and(|r| r.components().next().is_some())
}

/// A save in progress or a crash's leftover (`w3proj::atomic`), and a name with a `\` (a stray, never listed): no change of the map's.
fn is_noise(name: &str) -> bool {
    w3proj::atomic::is_temp(name) || name.contains('\\')
}

/// Whether a top-level folder of the project is watched itself (all but the ignored ones).
fn watched_top(root: &Path, path: &Path) -> bool {
    path.parent() == Some(root) && !ignored(root, path) && path.is_dir()
}

enum Msg {
    Paths(Vec<PathBuf>, bool),
    All,
}

/// The running watcher; dropping it ends its thread (the channel closes). The root is watched itself, not below it,
/// and each top-level folder but the ignored ones, below it too: inotify would walk `.git/objects` and `node_modules`
/// otherwise. A top-level folder made later is added by the thread, which holds the watcher weakly.
#[derive(Default)]
pub struct ProjectWatch(Mutex<Option<(String, Arc<Mutex<RecommendedWatcher>>)>>);

fn start(app: AppHandle, root: &str) -> Result<Arc<Mutex<RecommendedWatcher>>, String> {
    let (tx, rx): (Sender<Msg>, _) = channel();
    let base = PathBuf::from(root);
    let skip = base.clone();
    let mut watcher = recommended_watcher(move |res: notify::Result<notify::Event>| {
        let _ = tx.send(match res {
            Err(_) => Msg::All,
            Ok(event) if event.need_rescan() => Msg::All,
            Ok(event) if matches!(event.kind, EventKind::Access(_)) => return,
            Ok(event) if event.paths.is_empty() => Msg::All,
            Ok(event) => Msg::Paths(event.paths, !matches!(event.kind, EventKind::Modify(ModifyKind::Data(_) | ModifyKind::Metadata(_) | ModifyKind::Any))),
        });
    })
    .map_err(|e| e.to_string())?;
    watcher.watch(&base, RecursiveMode::NonRecursive).map_err(|e| e.to_string())?;
    for entry in std::fs::read_dir(&base).map_err(|e| e.to_string())?.flatten() {
        let path = entry.path();
        if watched_top(&base, &path) {
            // A folder that can't be watched (taken away meanwhile) is left; the focus check still sees its files.
            let _ = watcher.watch(&path, RecursiveMode::Recursive);
        }
    }
    let watcher = Arc::new(Mutex::new(watcher));
    let weak = Arc::downgrade(&watcher);
    let root = root.to_string();
    std::thread::spawn(move || {
        // A burst (a checkout) is reported once it has been quiet for a second, so editors don't reload half-written files.
        let mut d = Debounce::new(Duration::from_millis(1000), Duration::from_millis(5000));
        let mut changes = Changes::default();
        loop {
            let got = match d.wait(Instant::now()) {
                Some(w) => rx.recv_timeout(w),
                None => rx.recv().map_err(|_| RecvTimeoutError::Disconnected),
            };
            match got {
                Ok(msg) => {
                    match msg {
                        Msg::All => changes.all(),
                        Msg::Paths(paths, structural) => {
                            for p in &paths {
                                if let (true, Some(w)) = (watched_top(&skip, p), weak.upgrade()) {
                                    let _ = w.lock().unwrap().watch(p, RecursiveMode::Recursive);
                                }
                            }
                            changes.note(&skip, &paths, structural, |p| p.is_dir());
                        }
                    }
                    if !changes.is_empty() {
                        d.note(Instant::now());
                    }
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return,
            }
            if d.take(Instant::now()) {
                let _ = app.emit("w3://project-changed", serde_json::json!({ "root": root, "paths": changes.take() }));
            }
        }
    });
    Ok(watcher)
}

/// Watches the project folder (replacing the watcher of an earlier one). Fails where the system can't: the app
/// keeps to checking when the window gets the focus. The page calls it through `scoped::project_watch`.
pub fn project_watch(app: AppHandle, watch: &ProjectWatch, root: String) -> Result<(), String> {
    let mut slot = watch.0.lock().unwrap();
    if slot.as_ref().is_some_and(|(r, _)| *r == root) {
        return Ok(());
    }
    *slot = None;
    let watcher = start(app, &root)?;
    *slot = Some((root, watcher));
    Ok(())
}

#[tauri::command]
pub fn project_unwatch(watch: State<ProjectWatch>) {
    *watch.0.lock().unwrap() = None;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_git_and_target_are_left_out_anything_else_counts() {
        let root = Path::new("/p");
        for p in ["/p/build/x.blp", "/p/.git/index", "/p/target/debug/a", "/p/BUILD/y", "/p/.git"] {
            assert!(ignored(root, Path::new(p)), "{p}");
        }
        for p in ["/p/map/war3map.doo.json", "/p/map/build/x", "/p/.w3proj/settings.json", "/p/builds/a", "/p/map/terrain/main/terrain.txt"] {
            assert!(!ignored(root, Path::new(p)), "{p}");
        }
        assert!(!ignored(root, Path::new("/elsewhere/build/x")), "outside the root nothing is judged");
    }

    fn no_dir(_: &Path) -> bool {
        false
    }

    #[test]
    fn changes_collect_paths_below_the_root_and_leave_out_ignored_and_temporary_ones() {
        let root = Path::new("/p");
        let mut c = Changes::default();
        assert!(c.is_empty());
        let mut paths: Vec<PathBuf> = ["/p/map/b.txt", "/p/map/a.txt", "/p/map/b.txt", "/p/.git/index", "/p/build/x", "/p/map/.a.txt.12-3.tmp", "/elsewhere/z", "/p"]
            .iter().map(PathBuf::from).collect();
        // On Unix a `\` is part of a file name (a stray, never listed); on Windows it parts folders, so `x\y` is a real path there.
        if cfg!(unix) {
            paths.push(PathBuf::from("/p/map/x\\y"));
        }
        c.note(root, &paths, false, no_dir);
        assert_eq!(c.take(), Some(vec!["/p/map/a.txt".to_string(), "/p/map/b.txt".to_string()]), "sorted, once each");
        assert!(c.is_empty() && c.take() == Some(vec![]), "taking starts the next burst");
        c.note(root, &[PathBuf::from("/p/.git/HEAD")], false, no_dir);
        assert!(c.is_empty(), "only ignored paths: nothing to report");
    }

    #[test]
    fn changes_become_all_over_the_cap_on_a_rescan_and_on_a_folder_made() {
        let root = Path::new("/p");
        let mut c = Changes::default();
        let many: Vec<PathBuf> = (0..=MAX_PATHS).map(|i| PathBuf::from(format!("/p/map/f{i}"))).collect();
        c.note(root, &many[..MAX_PATHS], false, no_dir);
        assert_eq!(c.take().map(|v| v.len()), Some(MAX_PATHS), "at the cap: still paths");
        c.note(root, &many, false, no_dir);
        assert_eq!(c.take(), None, "over the cap: all");
        let mut c = Changes::default();
        c.note(root, &[PathBuf::from("/p/map/a")], false, no_dir);
        c.all();
        c.note(root, &[PathBuf::from("/p/map/b")], false, no_dir);
        assert_eq!(c.take(), None, "a rescan: all, later paths add nothing");
        let isdir = |p: &Path| p.ends_with("newdir");
        let mut c = Changes::default();
        c.note(root, &[PathBuf::from("/p/map/newdir")], false, isdir);
        assert!(c.is_empty(), "a folder's own modified is no change");
        c.note(root, &[PathBuf::from("/p/map/newdir")], true, isdir);
        assert_eq!(c.take(), None, "a folder made: all");
    }

    #[test]
    fn only_top_level_folders_that_are_not_ignored_are_watched_themselves() {
        let dir = std::env::temp_dir().join(format!("w3proj-top-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        for d in ["map", ".git", "node_modules", "build", "sub/deep"] {
            std::fs::create_dir_all(dir.join(d)).unwrap();
        }
        std::fs::write(dir.join("file.txt"), "x").unwrap();
        assert!(watched_top(&dir, &dir.join("map")) && watched_top(&dir, &dir.join("sub")));
        for p in [".git", "node_modules", "build", "file.txt", "sub/deep", "missing"] {
            assert!(!watched_top(&dir, &dir.join(p)), "{p}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_burst_is_reported_once_after_it_ends() {
        let t0 = Instant::now();
        let ms = Duration::from_millis;
        let mut d = Debounce::new(ms(250), ms(2000));
        assert!(d.wait(t0).is_none() && !d.take(t0));
        d.note(t0);
        d.note(t0 + ms(100));
        assert!(!d.take(t0 + ms(300)), "100 + 250 not reached");
        assert!(d.take(t0 + ms(350)));
        assert!(!d.take(t0 + ms(400)), "once");
        assert!(d.wait(t0 + ms(400)).is_none());
    }

    #[test]
    fn a_steady_stream_is_reported_after_the_longest_wait() {
        let t0 = Instant::now();
        let ms = Duration::from_millis;
        let mut d = Debounce::new(ms(250), ms(2000));
        let mut at = 0;
        while at < 2000 {
            d.note(t0 + ms(at));
            assert!(!d.take(t0 + ms(at)), "{at}");
            at += 100;
        }
        assert!(d.take(t0 + ms(2000)));
    }

    #[test]
    fn a_real_write_in_a_temp_folder_is_seen_and_a_build_write_is_not() {
        let dir = std::env::temp_dir().join(format!("w3proj-watch-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("build")).unwrap();
        std::fs::create_dir_all(dir.join("map")).unwrap();
        let root = dir.canonicalize().unwrap();
        let (tx, rx) = channel::<std::path::PathBuf>();
        let mut w = recommended_watcher(move |res: notify::Result<notify::Event>| {
            if let Ok(e) = res {
                for p in e.paths {
                    let _ = tx.send(p);
                }
            }
        })
        .unwrap();
        w.watch(&root, RecursiveMode::Recursive).unwrap();
        std::fs::write(root.join("build").join("a.txt"), "x").unwrap();
        std::fs::write(root.join("map").join("b.txt"), "x").unwrap();
        let mut seen_map = false;
        let end = Instant::now() + Duration::from_secs(5);
        while Instant::now() < end && !seen_map {
            if let Ok(p) = rx.recv_timeout(Duration::from_millis(200)) {
                if !ignored(&root, &p) && p.ends_with("b.txt") {
                    seen_map = true;
                }
            }
        }
        drop(w);
        let _ = std::fs::remove_dir_all(&dir);
        assert!(seen_map, "the write below map/ was reported");
    }
}
