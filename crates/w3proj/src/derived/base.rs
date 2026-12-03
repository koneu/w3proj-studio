//! The copy of the sources the record was made from, for `w3proj rebuild`'s shadow update.

use super::*;

// ---- the sources of the last record (for an incremental shadow update) ----
//
// The app updates shadows only where an edit changed them, from the terrain and doodads it loaded (the state before).
// `w3proj rebuild` has only the files, so it keeps a copy of the source files the record was made from, in
// `build/derived/last-sources/` (flat terrain only: a split terrain's files are many and answered by the backend's
// flat view), and updates the stored war3map.shd only where the cells' prediction changed between that copy and now,
// so the cells the World Editor baked stay. The copy counts only while it is the record's: `base` checks that.

/// The copy of the last record's sources, relative to the project.
pub const BASE_DIR: [&str; 3] = ["build", "derived", "last-sources"];
pub(super) const BASE_MANIFEST: &str = "sources.json";

pub(super) fn base_dir(project: &Path) -> std::path::PathBuf {
    BASE_DIR.iter().fold(project.to_path_buf(), |p, c| p.join(c))
}

/// Records the sources (`record`) and keeps a copy of them as the base of the next incremental shadow update
/// (`base`). A copy that can't be made (a file changed since `sources` was taken, a split terrain) is left out, and the
/// old one removed: the next update is made in whole.
pub fn record_with_base(project: &Path, sources: &Sources) -> Result<()> {
    record(project, sources)?;
    keep_base(project, sources)
}

pub(super) fn keep_base(project: &Path, sources: &Sources) -> Result<()> {
    let dir = base_dir(project);
    // The manifest goes first: a copy cut short is no base.
    match fs::remove_file(dir.join(BASE_MANIFEST)) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.into()),
    }
    let flat = !sources.is_empty() && sources.keys().all(|k| SOURCES.iter().any(|s| s.eq_ignore_ascii_case(k)));
    let mut copies = BTreeMap::new();
    if flat {
        let map = project.join(MAP_DIR);
        for name in sources.keys() {
            match fs::read(map.join(name)) {
                Ok(b) if sources.get(name) == Some(&fingerprint(&b)) => {
                    copies.insert(name.clone(), b);
                }
                _ => {
                    copies.clear();
                    break;
                }
            }
        }
    }
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if !copies.contains_key(&name) && entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
    if copies.is_empty() {
        let _ = fs::remove_dir(&dir);
        return Ok(());
    }
    for (name, bytes) in &copies {
        crate::project::write_if_changed(&dir.join(name), bytes)?;
    }
    let mut text = serde_json::to_string_pretty(sources).map_err(|e| Error::Format(e.to_string()))?;
    text.push('\n');
    write_atomic(&dir.join(BASE_MANIFEST), text.as_bytes())
}

/// The copy of the sources of the last record, when it is the record's (the manifest equals the record's `files` group
/// and every copied file still has its fingerprint): file name under `map/` → bytes. None: no copy, or one the record
/// has left behind (the app recorded later, a file was touched).
pub fn base(project: &Path) -> Result<Option<BTreeMap<String, Vec<u8>>>> {
    let dir = base_dir(project);
    let manifest = match fs::read(dir.join(BASE_MANIFEST)) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(Error::Project(format!("{}/{BASE_MANIFEST} can't be read: {e}", BASE_DIR.join("/")))),
    };
    let Ok(listed) = serde_json::from_slice::<Sources>(&manifest) else { return Ok(None) };
    let recorded = match fs::read(project.join(STAMP_FILE)).ok().and_then(|b| parse(&b, false)) {
        Some(Some(r)) if !r.contains_key(CLOSED_KEY) => r,
        _ => return Ok(None),
    };
    if recorded != listed {
        return Ok(None);
    }
    let mut out = BTreeMap::new();
    for (name, print) in &listed {
        match fs::read(dir.join(name)) {
            Ok(b) if &fingerprint(&b) == print => {
                out.insert(name.clone(), b);
            }
            _ => return Ok(None),
        }
    }
    Ok(Some(out))
}
