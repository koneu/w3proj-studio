//! The live watcher on the open project folder: a change made by something else while Studio has the focus (git
//! checkout, another editor, an AI tool writing files) is reported as `w3://project-changed` once the writes have
//! settled. The app then runs the same check it runs when the window gets the focus back (what is Studio's own write
//! it tells apart there), so this only says "look now". Where a watcher can't be made the app keeps the focus check.

use std::path::{Component, Path};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::Mutex;
use std::time::{Duration, Instant};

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
    pub fn pending(&self) -> bool {
        self.last.is_some()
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

/// The running watcher; dropping it ends its thread (the channel closes).
#[derive(Default)]
pub struct ProjectWatch(Mutex<Option<(String, RecommendedWatcher)>>);

fn start(app: AppHandle, root: &str) -> Result<RecommendedWatcher, String> {
    let (tx, rx): (Sender<()>, _) = channel();
    let base = std::path::PathBuf::from(root);
    let skip = base.clone();
    let mut watcher = recommended_watcher(move |res: notify::Result<notify::Event>| {
        let Ok(event) = res else { return };
        if matches!(event.kind, EventKind::Access(_)) {
            return;
        }
        if event.paths.iter().any(|p| !ignored(&skip, p)) || event.paths.is_empty() {
            let _ = tx.send(());
        }
    })
    .map_err(|e| e.to_string())?;
    watcher.watch(&base, RecursiveMode::Recursive).map_err(|e| e.to_string())?;
    let root = root.to_string();
    std::thread::spawn(move || {
        let mut d = Debounce::new(Duration::from_millis(250), Duration::from_millis(2000));
        loop {
            let got = match d.wait(Instant::now()) {
                Some(w) => rx.recv_timeout(w),
                None => rx.recv().map_err(|_| RecvTimeoutError::Disconnected),
            };
            match got {
                Ok(()) => d.note(Instant::now()),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return,
            }
            if d.take(Instant::now()) {
                let _ = app.emit("w3://project-changed", serde_json::json!({ "root": root }));
            }
        }
    });
    Ok(watcher)
}

/// Watches the project folder (replacing the watcher of an earlier one). Fails where the system can't: the app
/// keeps to checking when the window gets the focus.
#[tauri::command]
pub fn project_watch(app: AppHandle, watch: State<ProjectWatch>, root: String) -> Result<(), String> {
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

    #[test]
    fn a_burst_is_reported_once_after_it_ends() {
        let t0 = Instant::now();
        let ms = Duration::from_millis;
        let mut d = Debounce::new(ms(250), ms(2000));
        assert!(!d.pending() && d.wait(t0).is_none() && !d.take(t0));
        d.note(t0);
        d.note(t0 + ms(100));
        assert!(!d.take(t0 + ms(300)), "100 + 250 not reached");
        assert!(d.take(t0 + ms(350)));
        assert!(!d.take(t0 + ms(400)), "once");
        assert!(!d.pending());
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
