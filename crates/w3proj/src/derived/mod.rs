//! Whether a project's derived files (pathing war3map.wpm, shadows war3map.shd, the minimap
//! war3mapMap.blp) still follow its terrain and doodads.
//!
//! The app makes them from war3map.w3e and war3map.doo, after a terrain save at once and a few
//! seconds after a tool's edit; this crate can't make them (that needs the game's pathing textures
//! and models). So whoever made them records here what the sources were (`record`): an unpack from
//! a map (the World Editor made its files from each other), the app after it wrote them. A pack
//! outside the app checks that record (`check`): sources changed since mean the derived files in
//! the project are older than the ground and doodads they'd go into the map with.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use crate::project::{write_atomic, MAP_DIR};
use crate::{Error, Result};

/// The record, in the project folder.
pub const STAMP_FILE: &str = "build/derived-from.json";

const FORMAT: &str = "w3proj.derived-from/1";

/// The files under `map/` the derived files are made from, raw or as text (any case), and with the
/// split terrain layout every file under `map/terrain/` (`sources`).
const SOURCES: &[&str] = &["war3map.w3e", "war3map.w3e.txt", "war3map.doo", "war3map.doo.json"];

/// The files the sources go into, for messages.
pub const DERIVED: &str = "pathing (war3map.wpm), shadows (war3map.shd) and the minimap (war3mapMap.blp)";

/// The project's source files as they are now: file name under `map/` → a fingerprint of its bytes.
/// Absent ones aren't in it; one that is there but can't be read is an error.
pub type Sources = BTreeMap<String, String>;

pub fn sources(project: &Path) -> Result<Sources> {
    // The split terrain layout: every file under map/terrain/ counts (`terrain/<path>`).
    read_sources(project, &|_| false)
}

/// The key of a record made while subterrains were closed (`sources_open`): how many. Not a file name (`?` can't be one
/// on Windows), so it never stands for a source.
pub const CLOSED_KEY: &str = "?closed-subterrains";

/// The sources as the app records them after making the derived files from what it has loaded: `sources`, but with
/// subterrains closed (`crate::terrain_open`) their files are left out (never read) and `CLOSED_KEY` says how many there
/// were, so `check` takes the files for stale whatever else matches (they can't follow a map that wasn't all there).
pub fn sources_open(project: &Path) -> Result<Sources> {
    let map = project.join(MAP_DIR);
    if !crate::terrain_layout::is_split_on_disk(&map)? {
        return sources(project);
    }
    let bytes = fs::read(map.join(crate::terrain_layout::DIR).join("terrain.json")).map_err(|e| Error::Project(format!("map/{} can't be read: {e}", crate::terrain_layout::LAYOUT_FILE)))?;
    let layout = crate::terrain_layout::Layout::parse(&bytes)?;
    let Some(partial) = crate::terrain_open::of_map_dir(&map, &layout)? else { return sources(project) };
    let closed: Vec<String> = layout.subterrains.iter().zip(&partial.open).filter(|(_, o)| !**o).map(|(s, _)| format!("{}/{}/", crate::terrain_layout::DIR, s.folder)).collect();
    let mut out = read_sources(project, &|path| closed.iter().any(|c| path.starts_with(c.as_str())))?;
    out.insert(CLOSED_KEY.to_string(), partial.closed_count().to_string());
    Ok(out)
}

/// The source files' fingerprints (`sources`), those under `map/` whose path `skip` names left out unread.
fn read_sources(project: &Path, skip: &dyn Fn(&str) -> bool) -> Result<Sources> {
    let map = project.join(MAP_DIR);
    let mut out = Sources::new();
    let entries = match fs::read_dir(&map) {
        Ok(e) => e,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(out),
        Err(e) => return Err(Error::Project(format!("{} can't be read: {e}", map.display()))),
    };
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if !SOURCES.iter().any(|s| s.eq_ignore_ascii_case(&name)) || !entry.file_type()?.is_file() {
            continue;
        }
        let bytes = fs::read(entry.path()).map_err(|e| Error::Project(format!("{MAP_DIR}/{name} can't be read: {e}")))?;
        out.insert(name, fingerprint(&bytes));
    }
    if crate::terrain_layout::is_split_on_disk(&map)? {
        for path in crate::terrain_layout::FOLDER.paths(&map)? {
            if skip(&path) {
                continue;
            }
            let bytes = crate::folder_codec::read(&map, &path)?;
            out.insert(path, fingerprint(&bytes));
        }
    }
    Ok(out)
}

/// FNV-1a (64 bit) and the length: it tells an edited file from the one recorded, nothing more.
fn fingerprint(bytes: &[u8]) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{h:016x}-{}", bytes.len())
}

/// Records that the derived files follow `sources` (taken before they were made: a source written
/// meanwhile then shows as changed). A project with no source files gets no record. The map script's
/// group in the record (`record_script`) stays as it is.
pub fn record(project: &Path, sources: &Sources) -> Result<()> {
    if sources.is_empty() {
        return Ok(());
    }
    write_group(project, "files", Some(sources), Absent::Clear)
}

/// Sets one group of the record (`files`: pathing, shadows and the minimap; `script`: the map script), or removes it
/// (None); the other stays. A record that can't be read is written anew by `record` (it says what pathing, shadows and
/// the minimap follow, all a record said before the script had a group), and is an error for the script's group: written
/// over, a record whose terrain group refused a pack would let it through.
fn write_group(project: &Path, key: &str, sources: Option<&Sources>, absent: Absent) -> Result<()> {
    let _held = RecordLock::take(project);
    let path = project.join(STAMP_FILE);
    let old = match fs::read(&path) {
        Ok(b) => Some(b),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) if key == "files" => None,
        Err(e) => return Err(Error::Project(format!("{STAMP_FILE} is there but can't be read ({e}): the map script's record isn't written"))),
    };
    let parsed = old
        .as_deref()
        .and_then(|b| serde_json::from_slice::<serde_json::Value>(b).ok())
        .filter(|d| d.get("format").and_then(serde_json::Value::as_str) == Some(FORMAT))
        .and_then(|d| d.as_object().cloned());
    if parsed.is_none() && old.is_some() && key != "files" {
        return Err(Error::Project(format!("{STAMP_FILE} isn't a record of the derived files' sources: the map script's record isn't written (W3Proj Studio's save or `w3proj rebuild` writes it anew)")));
    }
    let mut doc = parsed.unwrap_or_default();
    doc.insert("format".into(), FORMAT.into());
    match sources {
        Some(s) => {
            let value = serde_json::to_value(s).map_err(|e| Error::Format(e.to_string()))?;
            doc.insert(key.into(), if key == "files" { value } else { serde_json::json!({ "files": value }) });
        }
        None => {
            doc.remove(key);
        }
    }
    match absent {
        Absent::Keep => {}
        Absent::Clear => {
            doc.remove(ABSENT_KEY);
        }
        Absent::Set(names) if names.is_empty() => {
            doc.remove(ABSENT_KEY);
        }
        Absent::Set(names) => {
            doc.insert(ABSENT_KEY.into(), names.into());
        }
    }
    if !doc.keys().any(|k| k != "format" && k != ABSENT_KEY) {
        // Only the format is left: no record.
        if old.is_some() {
            fs::remove_file(&path)?;
        }
        return Ok(());
    }
    let mut text = serde_json::to_string_pretty(&serde_json::Value::Object(doc)).map_err(|e| Error::Format(e.to_string()))?;
    text.push('\n');
    if old.as_deref() == Some(text.as_bytes()) {
        return Ok(());
    }
    write_atomic(&path, text.as_bytes())
}

/// Held while a group of the record is read, changed and written back (`write_group`), so two writers (the app's
/// `record` after making pathing, shadows and the minimap, a sync's `record_script`, in one process or the app and the
/// CLI) never write back a record read before the other's write, losing that group. An OS lock on a file outside the
/// project (in the temporary folder, named after the project's path: nothing turns up in its git status), which the OS
/// lets go when a process ends however it ends. Where that file can't be opened or locked, a lock within the process.
struct RecordLock {
    _file: Option<fs::File>,
    _inner: Option<std::sync::MutexGuard<'static, ()>>,
}

impl RecordLock {
    fn take(project: &Path) -> RecordLock {
        if let Some(file) = Self::lock_file(project) {
            if file.lock().is_ok() {
                return RecordLock { _file: Some(file), _inner: None };
            }
        }
        static INNER: std::sync::Mutex<()> = std::sync::Mutex::new(());
        RecordLock { _file: None, _inner: Some(INNER.lock().unwrap_or_else(|e| e.into_inner())) }
    }

    fn lock_file(project: &Path) -> Option<fs::File> {
        let full = fs::canonicalize(project).unwrap_or_else(|_| project.to_path_buf());
        let dir = crate::studio_temp().ok()?.join("locks");
        fs::create_dir_all(&dir).ok()?;
        let name = format!("derived-from-{}.lock", fingerprint(full.to_string_lossy().as_bytes()));
        fs::OpenOptions::new().read(true).write(true).create(true).truncate(false).open(dir.join(name)).ok()
    }
}

/// Records the sources as they are now, for derived files that weren't made anew: they follow the same map as before
/// under other file names (a split, a merge, a relayout), so what the map came without (`absent`) stays.
pub fn record_now(project: &Path) -> Result<()> {
    let sources = sources(project)?;
    if sources.is_empty() {
        return Ok(());
    }
    write_group(project, "files", Some(&sources), Absent::Keep)
}

/// `record_now`, and a copy of the sources kept as the base of the next incremental shadow update (`base`): for a sync
/// from a map, whose shadows (the World Editor's) follow exactly these sources.
pub fn record_now_with_base(project: &Path) -> Result<()> {
    record_now(project)?;
    let sources = sources(project)?;
    if sources.is_empty() {
        return Ok(());
    }
    keep_base(project, &sources)
}

/// Records the sources as a sync from a map left them: its derived files follow them, and those of `REQUIRED` it came
/// without (`store`: the ones it has) are noted as absent, so a pack of the unchanged project leaves them out as the
/// map did instead of refusing (`missing`). Making the derived files anew (`record`) forgets the note.
pub fn record_synced(project: &Path, store: &BTreeMap<String, Vec<u8>>) -> Result<()> {
    let sources = sources(project)?;
    if sources.is_empty() {
        return Ok(());
    }
    let absent = REQUIRED.iter().filter(|names| !store.keys().any(|k| names.iter().any(|n| n.eq_ignore_ascii_case(k)))).map(|names| names[0].to_string()).collect();
    write_group(project, "files", Some(&sources), Absent::Set(absent))
}

/// What a write of the record does with its list of derived files the map came without (`record_synced`).
enum Absent {
    Keep,
    Clear,
    Set(Vec<String>),
}

const ABSENT_KEY: &str = "absent";

/// The derived files the record says the map came without (`record_synced`); none without a record.
fn absent(project: &Path) -> Vec<String> {
    let doc: Option<serde_json::Value> = fs::read(project.join(STAMP_FILE)).ok().and_then(|b| serde_json::from_slice(&b).ok());
    doc.as_ref()
        .and_then(|d| d.get(ABSENT_KEY)?.as_array().cloned())
        .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
        .unwrap_or_default()
}

#[derive(Debug, PartialEq)]
pub enum Freshness {
    /// The sources are those recorded.
    Fresh,
    /// No record (a project from before records were kept): nothing can be told.
    Unknown,
    /// These source files changed, appeared or went since the record.
    Stale(Vec<String>),
    /// The record is there but can't be read (why).
    Unreadable(String),
    /// They were made while this many subterrains were closed (`sources_open`): they follow part of the map only.
    Partial(usize),
}

impl Freshness {
    /// What a refusal says about a record that was made with subterrains closed.
    pub fn partial_text(n: usize) -> String {
        format!(
            "{n} subterrain{} {} closed when they were saved, so they follow part of the map only: open all subterrains in Studio and save, or run `w3proj rebuild`",
            if n == 1 { "" } else { "s" },
            if n == 1 { "was" } else { "were" }
        )
    }
}

pub fn check(project: &Path) -> Result<Freshness> {
    check_group(project, false, &sources)
}

/// `check` of one group of the record: pathing, shadows and the minimap, or (`script`) the map script.
fn check_group(project: &Path, script: bool, now: &dyn Fn(&Path) -> Result<Sources>) -> Result<Freshness> {
    let path = project.join(STAMP_FILE);
    let bytes = match fs::read(&path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Freshness::Unknown),
        Err(e) => return Ok(Freshness::Unreadable(format!("{STAMP_FILE} is there but can't be read ({e})"))),
    };
    let recorded = match parse(&bytes, script) {
        Some(Some(r)) => r,
        Some(None) => return Ok(Freshness::Unknown),
        None => return Ok(Freshness::Unreadable(format!("{STAMP_FILE} isn't a record of the derived files' sources"))),
    };
    if let Some(n) = recorded.get(CLOSED_KEY) {
        return Ok(Freshness::Partial(n.parse().unwrap_or(1)));
    }
    let now = now(project)?;
    let lower = |m: &Sources| m.iter().map(|(k, v)| (k.to_ascii_lowercase(), v.clone())).collect::<BTreeMap<_, _>>();
    let (was, is) = (lower(&recorded), lower(&now));
    let mut changed: Vec<String> = is
        .iter()
        .filter(|(k, v)| was.get(*k) != Some(*v))
        .map(|(k, _)| k.clone())
        .chain(was.keys().filter(|k| !is.contains_key(*k)).cloned())
        .collect();
    changed.sort();
    changed.dedup();
    Ok(if changed.is_empty() { Freshness::Fresh } else { Freshness::Stale(changed) })
}

/// A group of the record: None when the record isn't one (another format, a group that isn't a list of fingerprints),
/// Some(None) when it hasn't the group.
fn parse(bytes: &[u8], script: bool) -> Option<Option<Sources>> {
    let doc: serde_json::Value = serde_json::from_slice(bytes).ok()?;
    if doc.get("format")?.as_str()? != FORMAT {
        return None;
    }
    let group = if script {
        match doc.get("script") {
            None => return Some(None),
            Some(s) => s.get("files")?,
        }
    } else {
        match doc.get("files") {
            None => return Some(None),
            Some(f) => f,
        }
    };
    group.as_object()?.iter().map(|(k, v)| Some((k.clone(), v.as_str()?.to_string()))).collect::<Option<Sources>>().map(Some)
}

mod base;
mod migrate;
mod script;
mod store;
pub use base::*;
pub use migrate::*;
pub use script::*;
pub use store::*;

#[cfg(test)]
mod tests {
    use super::*;

    fn project(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("w3proj-derived-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join(MAP_DIR)).unwrap();
        fs::write(dir.join("map/war3map.w3e.txt"), "ground").unwrap();
        fs::write(dir.join("map/war3map.doo.json"), "{}").unwrap();
        fs::write(dir.join("map/war3map.wpm"), "pathing").unwrap();
        dir
    }

    /// The lock is in Studio's own temp folder (crate::studio_temp: this user's alone), not in one every user shares.
    #[test]
    #[cfg(unix)]
    fn the_record_lock_is_in_studios_own_temp_folder() {
        let dir = project("lock");
        let full = fs::canonicalize(&dir).unwrap();
        let name = format!("derived-from-{}.lock", fingerprint(full.to_string_lossy().as_bytes()));
        let _file = RecordLock::lock_file(&dir).unwrap();
        assert!(crate::studio_temp().unwrap().join("locks").join(name).is_file());
        fs::remove_dir_all(&dir).unwrap();
    }

    /// The copy of the last record's sources is the base only while it is the record's.
    #[test]
    fn the_copy_of_the_last_sources_is_a_base_only_while_the_record_is_theirs() {
        let dir = project("base");
        assert_eq!(base(&dir).unwrap(), None, "no record, no copy");
        record_now_with_base(&dir).unwrap();
        let got = base(&dir).unwrap().expect("a copy after record_now");
        assert_eq!(got.get("war3map.w3e.txt").map(Vec::as_slice), Some(b"ground".as_slice()));
        assert_eq!(got.len(), 2, "the sources only, not the pathing file");
        // The ground is edited and recorded by the app (record, no copy): the old copy is no base for it.
        fs::write(dir.join("map/war3map.w3e.txt"), "hills").unwrap();
        record(&dir, &sources(&dir).unwrap()).unwrap();
        assert_eq!(base(&dir).unwrap(), None, "the record moved on");
        // Recorded with a copy again: the base is the new state.
        record_with_base(&dir, &sources(&dir).unwrap()).unwrap();
        assert_eq!(base(&dir).unwrap().unwrap().get("war3map.w3e.txt").map(Vec::as_slice), Some(b"hills".as_slice()));
        // A copied file touched since is no base; a missing manifest neither.
        fs::write(base_dir(&dir).join("war3map.w3e.txt"), "other").unwrap();
        assert_eq!(base(&dir).unwrap(), None);
        record_with_base(&dir, &sources(&dir).unwrap()).unwrap();
        assert!(base(&dir).unwrap().is_some());
        fs::remove_file(base_dir(&dir).join(BASE_MANIFEST)).unwrap();
        assert_eq!(base(&dir).unwrap(), None);
        // A source gone from the list is gone from the copy.
        fs::remove_file(dir.join("map/war3map.doo.json")).unwrap();
        record_with_base(&dir, &sources(&dir).unwrap()).unwrap();
        assert!(!base_dir(&dir).join("war3map.doo.json").exists());
        assert_eq!(base(&dir).unwrap().unwrap().len(), 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_source_changed_while_the_copy_is_made_leaves_no_base() {
        let dir = project("basemoved");
        let taken = sources(&dir).unwrap();
        fs::write(dir.join("map/war3map.doo.json"), "{\"doodads\":[]}").unwrap();
        record_with_base(&dir, &taken).unwrap();
        assert_eq!(base(&dir).unwrap(), None, "the copy would not be the state the record names");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_source_edited_after_the_record_is_stale_and_others_are_not() {
        let dir = project("edit");
        assert_eq!(check(&dir).unwrap(), Freshness::Unknown);
        record_now(&dir).unwrap();
        assert_eq!(check(&dir).unwrap(), Freshness::Fresh);
        // A derived file written afterwards changes nothing.
        fs::write(dir.join("map/war3map.wpm"), "new pathing").unwrap();
        assert_eq!(check(&dir).unwrap(), Freshness::Fresh);
        fs::write(dir.join("map/war3map.doo.json"), "{\"doodads\":[]}").unwrap();
        assert_eq!(check(&dir).unwrap(), Freshness::Stale(vec!["war3map.doo.json".into()]));
        record_now(&dir).unwrap();
        // Gone, and kept raw instead of as text: both count.
        fs::remove_file(dir.join("map/war3map.w3e.txt")).unwrap();
        fs::write(dir.join("map/war3map.w3e"), "raw").unwrap();
        assert_eq!(check(&dir).unwrap(), Freshness::Stale(vec!["war3map.w3e".into(), "war3map.w3e.txt".into()]));
        let _ = fs::remove_dir_all(&dir);
    }

    /// With the split terrain layout every file under map/terrain/ is a source.
    #[test]
    fn every_file_of_a_split_terrain_is_a_source() {
        let dir = project("split");
        fs::remove_file(dir.join("map/war3map.w3e.txt")).unwrap();
        fs::create_dir_all(dir.join("map/terrain/a")).unwrap();
        fs::write(dir.join("map/terrain/terrain.json"), "{\"format\":\"w3proj.terrain/1\"}").unwrap();
        fs::write(dir.join("map/terrain/a/terrain.txt"), "corners").unwrap();
        record_now(&dir).unwrap();
        assert_eq!(check(&dir).unwrap(), Freshness::Fresh);
        fs::write(dir.join("map/terrain/a/terrain.txt"), "corners 1 1").unwrap();
        assert_eq!(check(&dir).unwrap(), Freshness::Stale(vec!["terrain/a/terrain.txt".into()]));
        let _ = fs::remove_dir_all(&dir);
    }

    /// A project from before the local files were in build/: they move there, a chapter map's too, and .gitignore gets
    /// build/ instead of the old lines. What can't take its place (another file is there) stays, with its ignore line;
    /// a .gitignore that can't be added to moves nothing. Control: what belongs in git stays in .w3proj/.
    #[test]
    fn old_local_files_move_into_build() {
        let dir = std::env::temp_dir().join(format!("w3proj-derived-local-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let chapter = dir.join("maps/One.w3x");
        fs::create_dir_all(&chapter).unwrap();
        fs::write(chapter.join(crate::project::MANIFEST), "").unwrap();
        let put = |rel: &str, text: &str| {
            let p = dir.join(rel);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, text).unwrap();
        };
        let old = [
            ".w3proj/derived/war3map.wpm",
            ".w3proj/derived-from.json",
            ".w3proj/generated-script",
            ".w3proj/open-subterrains.json",
            ".w3proj/replaced-scripts/war3map.20261125-143005.j",
            ".w3proj/pathing.json.bak2",
            "maps/One.w3x/.w3proj/derived/war3map.j",
        ];
        for rel in old {
            put(rel, rel);
        }
        put(".w3proj/settings.json", "{}");
        let ignore = "mine\nbuild/\n/.w3proj/derived/\n/.w3proj/derived-from.json\n/maps/*/.w3proj/derived/\n/.w3proj/open-subterrains.json\n";
        fs::write(dir.join(".gitignore"), b"\xff not text").unwrap();
        assert!(move_local(&dir).unwrap_err().to_string().contains("isn't UTF-8"));
        assert!(old.iter().all(|rel| dir.join(rel).is_file()) && !dir.join("build").exists(), "nothing moved");

        put(".gitignore", ignore);
        // Another file at the new place of the stamp: both stay. The same one at the record's: the old one goes.
        put("build/generated-script", "newer");
        put("build/derived-from.json", ".w3proj/derived-from.json");
        let moved = move_local(&dir).unwrap();
        assert_eq!(moved.len(), old.len() - 1, "{moved:?}");
        for rel in old.iter().filter(|r| **r != ".w3proj/generated-script") {
            assert!(!dir.join(rel).exists(), "{rel} stayed");
            assert_eq!(fs::read_to_string(dir.join(rel.replace(".w3proj/", "build/"))).unwrap(), *rel);
        }
        assert_eq!(fs::read_to_string(dir.join("build/generated-script")).unwrap(), "newer");
        assert!(dir.join(".w3proj/generated-script").is_file() && dir.join(".w3proj/settings.json").is_file());
        assert!(!chapter.join(".w3proj").exists(), "an emptied .w3proj/ goes");
        assert_eq!(fs::read_to_string(dir.join(".gitignore")).unwrap(), "mine\nbuild/\n");
        assert!(move_local(&dir).unwrap().is_empty(), "nothing more to move");

        // A line whose file couldn't move stays.
        put(".w3proj/derived-from.json", "other");
        put(".gitignore", ignore);
        move_local(&dir).unwrap();
        assert_eq!(fs::read_to_string(dir.join(".gitignore")).unwrap(), "mine\nbuild/\n/.w3proj/derived-from.json\n");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_record_that_cant_be_read_is_not_taken_for_none() {
        let dir = project("bad");
        for bad in ["", "{ not json", "{\"format\":\"other\",\"files\":{}}", "{\"format\":\"w3proj.derived-from/1\",\"files\":{\"a\":1}}"] {
            fs::create_dir_all(dir.join("build")).unwrap();
            fs::write(dir.join(STAMP_FILE), bad).unwrap();
            assert!(matches!(check(&dir).unwrap(), Freshness::Unreadable(_)), "{bad:?}");
        }
        let _ = fs::remove_dir_all(&dir);
    }

    /// The hash is guard.ts scriptHash's (the same values there: guard.test.ts), over UTF-16 code units.
    #[test]
    fn the_script_hash_is_the_apps() {
        assert_eq!(script_hash(""), "811c9dc5");
        assert_eq!(script_hash("abc"), "1a47e90b");
        assert_eq!(script_hash("\u{e4}\u{20ac}\u{1F600}"), "3702d130");
    }

    /// The map script's group and the terrain's share the record: writing one keeps the other, each is checked on its
    /// own, and a record that can't be read isn't written over for the script (its terrain group would pass then).
    #[test]
    fn the_scripts_group_and_the_terrains_are_kept_apart() {
        let dir = project("script");
        fs::create_dir_all(dir.join("map/triggers")).unwrap();
        fs::write(dir.join("map/triggers/triggers.json"), "{}").unwrap();
        fs::write(dir.join("map/war3map.w3i.json"), "{}").unwrap();
        assert_eq!(check_script(&dir).unwrap(), Freshness::Unknown);
        record_script_now(&dir).unwrap();
        assert_eq!(check_script(&dir).unwrap(), Freshness::Fresh);
        assert_eq!(check(&dir).unwrap(), Freshness::Unknown, "the script's record says nothing of the terrain's files");
        record_now(&dir).unwrap();
        assert_eq!((check(&dir).unwrap(), check_script(&dir).unwrap()), (Freshness::Fresh, Freshness::Fresh));
        // A trigger file: only the script is stale; the terrain's doodads: both.
        fs::write(dir.join("map/triggers/triggers.json"), "{ }").unwrap();
        assert_eq!((check(&dir).unwrap(), check_script(&dir).unwrap()), (Freshness::Fresh, Freshness::Stale(vec!["triggers/triggers.json".into()])));
        record_script_now(&dir).unwrap();
        fs::write(dir.join("map/war3map.doo.json"), "{\"doodads\":[]}").unwrap();
        assert_eq!(check(&dir).unwrap(), Freshness::Stale(vec!["war3map.doo.json".into()]));
        assert_eq!(check_script(&dir).unwrap(), Freshness::Stale(vec!["war3map.doo.json".into()]));
        // Cleared: the terrain's group stays.
        clear_script_record(&dir).unwrap();
        assert_eq!(check_script(&dir).unwrap(), Freshness::Unknown);
        assert_eq!(check(&dir).unwrap(), Freshness::Stale(vec!["war3map.doo.json".into()]));
        // An unreadable record: an error for the script, never written over.
        fs::write(dir.join(STAMP_FILE), "{ not json").unwrap();
        assert!(record_script_now(&dir).is_err());
        assert_eq!(fs::read(dir.join(STAMP_FILE)).unwrap(), b"{ not json");
        assert!(matches!(check_script(&dir).unwrap(), Freshness::Unreadable(_)));
        let _ = fs::remove_dir_all(&dir);
    }

    /// The map preferences decide whether JassHelper compiles the script (Enable JassHelper): a changed war3mapExtra.txt
    /// makes the generated script stale, as guard.ts SCRIPT_INPUTS has it.
    #[test]
    fn the_map_preferences_are_a_source_of_the_script() {
        let dir = project("script-extra");
        fs::create_dir_all(dir.join("map/triggers")).unwrap();
        fs::write(dir.join("map/triggers/triggers.json"), "{}").unwrap();
        fs::write(dir.join("map/war3mapExtra.txt"), "").unwrap();
        record_script_now(&dir).unwrap();
        assert_eq!(check_script(&dir).unwrap(), Freshness::Fresh);
        fs::write(dir.join("map/war3mapExtra.txt"), "[MapExtraInfo]\nEnableJassHelper=true\n").unwrap();
        assert_eq!(check_script(&dir).unwrap(), Freshness::Stale(vec!["war3mapextra.txt".into()]));
        let _ = fs::remove_dir_all(&dir);
    }

    /// The app's `record` (after making pathing, shadows and the minimap) and a sync's `record_script` running at once:
    /// each rewrites the whole record, so without the lock one could write back a record it read before the other's
    /// write and lose that group. Each writer is the only one writing its group (round numbers going up), so a record
    /// read after a writer's round finished must hold that round or a later one in its group.
    #[test]
    fn the_terrains_and_the_scripts_writers_at_once_lose_no_group() {
        use std::sync::atomic::{AtomicI64, Ordering};
        use std::sync::Arc;
        let dir = project("race");
        const ROUNDS: i64 = 200;
        // The last round each writer finished (files, script); -1: none yet.
        let done = Arc::new([AtomicI64::new(-1), AtomicI64::new(-1)]);
        let round_in = |doc: &serde_json::Value, g: usize| -> i64 {
            let group = if g == 0 { doc.get("files") } else { doc.get("script").and_then(|s| s.get("files")) };
            group.and_then(|f| f.get("war3map.w3e.txt")).and_then(serde_json::Value::as_str).map_or(-1, |s| s.parse().unwrap())
        };
        let writer = |g: usize| {
            let (dir, done) = (dir.clone(), done.clone());
            std::thread::spawn(move || {
                for i in 0..ROUNDS {
                    let sources = Sources::from([("war3map.w3e.txt".to_string(), i.to_string())]);
                    if g == 0 { record(&dir, &sources) } else { record_script(&dir, &sources) }.unwrap();
                    done[g].store(i, Ordering::SeqCst);
                    let expected = [done[0].load(Ordering::SeqCst), done[1].load(Ordering::SeqCst)];
                    let doc: serde_json::Value = serde_json::from_slice(&fs::read(dir.join(STAMP_FILE)).unwrap()).unwrap();
                    for (k, name) in ["files", "script"].iter().enumerate() {
                        let got = round_in(&doc, k);
                        assert!(got >= expected[k], "the {name} group says round {got} after round {} was recorded: lost or written back old", expected[k]);
                    }
                }
            })
        };
        let (a, b) = (writer(0), writer(1));
        let (a, b) = (a.join(), b.join());
        let _ = fs::remove_dir_all(&dir);
        a.unwrap();
        b.unwrap();
    }

    #[test]
    fn a_project_with_no_sources_gets_no_record() {
        let dir = std::env::temp_dir().join(format!("w3proj-derived-none-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        record_now(&dir).unwrap();
        assert!(!dir.join(STAMP_FILE).exists());
        assert_eq!(check(&dir).unwrap(), Freshness::Unknown);
        let _ = fs::remove_dir_all(&dir);
    }
}
