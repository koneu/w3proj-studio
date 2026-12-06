//! Projects from before the local files were in `build/`.

use super::*;

// ---- projects from before the local files were in build/ ----

/// What was in `.w3proj/` and is in `build/` now, under the same name: files and folders. The backups of
/// `pathing.json` (`pathing.json.bak`, `.bak2`, …) go too (`old_local`).
pub(super) const LOCAL: [&str; 5] = ["derived", "derived-from.json", "generated-script", "open-subterrains.json", "replaced-scripts"];

/// The `.gitignore` lines Studio wrote while those were in `.w3proj/`, each with what it was for (relative to the
/// project; `*`: every chapter).
pub(super) const OLD_IGNORED: [(&str, &str); 6] = [
    ("/.w3proj/derived/", ".w3proj/derived"),
    ("/.w3proj/derived-from.json", ".w3proj/derived-from.json"),
    ("/.w3proj/open-subterrains.json", ".w3proj/open-subterrains.json"),
    ("/.w3proj/replaced-scripts/", ".w3proj/replaced-scripts"),
    ("/maps/*/.w3proj/derived/", "maps/*/.w3proj/derived"),
    ("/maps/*/.w3proj/derived-from.json", "maps/*/.w3proj/derived-from.json"),
];

/// A campaign project's chapter map folders; none for a map project.
pub(super) fn chapters(project: &Path) -> Result<Vec<std::path::PathBuf>> {
    let maps = project.join(crate::project::MAPS_DIR);
    let entries = match fs::read_dir(&maps) {
        Ok(e) => e,
        Err(e) if matches!(e.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory) => return Ok(Vec::new()),
        Err(e) => return Err(Error::Project(format!("{} can't be read: {e}", maps.display()))),
    };
    let mut out = Vec::new();
    for entry in entries {
        let path = entry?.path();
        if path.join(crate::project::MANIFEST).is_file() {
            out.push(path);
        }
    }
    out.sort();
    Ok(out)
}

/// The names under `.w3proj/` of `project` that belong in `build/` and are there.
pub(super) fn old_local(project: &Path) -> Result<Vec<String>> {
    let dir = project.join(".w3proj");
    let entries = match fs::read_dir(&dir) {
        Ok(e) => e,
        Err(e) if matches!(e.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory) => return Ok(Vec::new()),
        Err(e) => return Err(Error::Project(format!("{} can't be read: {e}", dir.display()))),
    };
    let mut out = Vec::new();
    for entry in entries {
        let name = entry?.file_name().to_string_lossy().into_owned();
        if LOCAL.contains(&name.as_str()) || name.starts_with("pathing.json.bak") {
            out.push(name);
        }
    }
    out.sort();
    Ok(out)
}

/// Moves `from` to `to`, a folder file by file. A file that is at `to` already: the same bytes, the old one goes;
/// others, both stay (the one in `build/` is the one read). The files moved or removed are added to `moved` (`shown`:
/// `from` relative to the project).
pub(super) fn move_into(from: &Path, to: &Path, shown: &str, moved: &mut Vec<String>) -> Result<()> {
    let failed = |e: std::io::Error| Error::Project(format!("{shown} can't be moved into build/: {e}"));
    if fs::symlink_metadata(from).map_err(failed)?.is_dir() {
        for entry in fs::read_dir(from).map_err(failed)? {
            let name = entry.map_err(failed)?.file_name();
            move_into(&from.join(&name), &to.join(&name), &format!("{shown}/{}", name.to_string_lossy()), moved)?;
        }
        // Only when empty: what couldn't move stays.
        let _ = fs::remove_dir(from);
        return Ok(());
    }
    match fs::read(to) {
        Ok(there) => {
            if there != fs::read(from).map_err(failed)? {
                return Ok(());
            }
            fs::remove_file(from).map_err(failed)?;
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            if let Some(dir) = to.parent() {
                fs::create_dir_all(dir).map_err(failed)?;
            }
            fs::rename(from, to).map_err(failed)?;
        }
        Err(e) => return Err(failed(e)),
    }
    moved.push(shown.to_string());
    Ok(())
}

/// A project (and a campaign's chapter maps) from before the local files were in `build/`: they move there from
/// `.w3proj/`, and `.gitignore` gets `build/` in place of the lines for the old places (one whose file couldn't move
/// stays). `.gitignore` is seen to first: when it can't be, nothing moves. The old paths of what moved, relative to the
/// project. Run when a project is opened, packed, synced or converted.
pub fn move_local(project: &Path) -> Result<Vec<String>> {
    let mut projects = vec![(String::new(), project.to_path_buf())];
    for chapter in chapters(project)? {
        let name = chapter.file_name().unwrap_or_default().to_string_lossy().into_owned();
        projects.push((format!("{}/{name}/", crate::project::MAPS_DIR), chapter));
    }
    let mut found = Vec::new();
    for (at, dir) in &projects {
        for name in old_local(dir)? {
            found.push((format!("{at}.w3proj/{name}"), dir.clone(), name));
        }
    }
    if found.is_empty() {
        return Ok(Vec::new());
    }
    // A chapter map opened by itself has no .gitignore: its campaign's covers it.
    let has_gitignore = project.join(".gitignore").exists();
    let in_campaign = project.parent().is_some_and(|p| p.file_name().is_some_and(|n| n == crate::project::MAPS_DIR) && p.parent().is_some_and(|c| c.join(crate::project::MANIFEST).is_file()));
    if has_gitignore || !in_campaign {
        ensure_ignored(project)?;
    }
    let mut moved = Vec::new();
    for (shown, dir, name) in found {
        move_into(&dir.join(".w3proj").join(&name), &dir.join("build").join(&name), &shown, &mut moved)?;
    }
    for (_, dir) in &projects {
        let _ = fs::remove_dir(dir.join(".w3proj"));
    }
    drop_old_ignored(project, &projects)?;
    Ok(moved)
}

/// Takes `OLD_IGNORED`'s lines whose files are gone out of the project's `.gitignore`; every other line stays as it is.
pub(super) fn drop_old_ignored(project: &Path, projects: &[(String, std::path::PathBuf)]) -> Result<()> {
    let path = project.join(".gitignore");
    let Ok(text) = fs::read_to_string(&path) else { return Ok(()) };
    let gone = |was: &str| match was.strip_prefix("maps/*/") {
        Some(rest) => projects.iter().filter(|(at, _)| !at.is_empty()).all(|(_, dir)| !dir.join(rest).exists()),
        None => !project.join(was).exists(),
    };
    let kept: String = text.split_inclusive('\n').filter(|line| !OLD_IGNORED.iter().any(|(old, was)| line.trim() == *old && gone(was))).collect();
    if kept != text {
        write_atomic(&path, kept.as_bytes())?;
    }
    Ok(())
}

/// A split project whose derived files are still in `map/` (split before the store existed): moved into the store, and
/// its `.gitignore` gets `IGNORED`. Nothing for a flat project. What was moved.
pub fn migrate(project: &Path) -> Result<Vec<String>> {
    if !uses_store(project)? {
        return Ok(Vec::new());
    }
    let moved = into_store(project)?;
    if !moved.is_empty() || store_dir(project).is_dir() {
        ensure_ignored(project)?;
    }
    Ok(moved)
}

/// The derived files a pack needs that a split project's store lacks (`REQUIRED`, the first name of each). None in a
/// flat project (its pack takes what `map/` has, as always). Ones the map itself came without (`record_synced`) aren't
/// missing: the record that lists them says the store still follows that map, or the pack is refused as stale anyway.
pub fn missing(project: &Path) -> Result<Vec<&'static str>> {
    if !uses_store(project)? {
        return Ok(Vec::new());
    }
    let have = read_store(project)?;
    let absent = absent(project);
    Ok(REQUIRED
        .iter()
        .filter(|names| !have.keys().any(|k| names.iter().any(|n| n.eq_ignore_ascii_case(k))))
        .map(|names| names[0])
        .filter(|name| !absent.iter().any(|a| a.eq_ignore_ascii_case(name)))
        .collect())
}

/// Writes a blank minimap (`BLANK_MINIMAP`, and `BLANK_MINIMAP_ICONS` as war3map.mmp) into a split project's store
/// where `missing` lists them, for a pack that can't make the real ones (no game to read the terrain textures from): the
/// game crashes when a map without war3mapMap.blp is selected (play checklist 02, 2026-12-05), so a pack never leaves
/// it out. The record isn't touched, so the minimap still counts as not following the terrain and Studio or
/// `w3proj rebuild` makes the real one. The names written.
pub fn fill_blank_minimap(project: &Path) -> Result<Vec<&'static str>> {
    let mut written = Vec::new();
    for name in missing(project)? {
        let bytes: &[u8] = match name {
            "war3mapMap.blp" => BLANK_MINIMAP,
            "war3map.mmp" => &BLANK_MINIMAP_ICONS,
            _ => continue,
        };
        fs::create_dir_all(store_dir(project))?;
        crate::atomic::write(&store_dir(project).join(name), bytes)?;
        written.push(name);
    }
    Ok(written)
}

/// Adds the `IGNORED` lines the project's `.gitignore` lacks (makes the file when there is none). A file that is there
/// but can't be read is an error, never written over. Whether it was changed.
pub fn ensure_ignored(project: &Path) -> Result<bool> {
    ensure_lines(project, &IGNORED)
}

/// Adds `lines` the project's `.gitignore` lacks (`ensure_ignored`).
pub fn ensure_lines(project: &Path, lines: &[&str]) -> Result<bool> {
    let path = project.join(".gitignore");
    let mut text = match fs::read(&path) {
        Ok(b) => String::from_utf8(b).map_err(|_| Error::Project(format!("{} isn't UTF-8 text: add {} to it by hand", path.display(), lines.join(", "))))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(Error::Project(format!("{} can't be read ({e}): add {} to it by hand", path.display(), lines.join(", ")))),
    };
    let have: Vec<&str> = text.lines().map(str::trim).collect();
    let add: Vec<&str> = lines.iter().copied().filter(|l| !have.contains(l)).collect();
    if add.is_empty() {
        return Ok(false);
    }
    if !text.is_empty() && !text.ends_with('\n') {
        text.push('\n');
    }
    for l in add {
        text.push_str(l);
        text.push('\n');
    }
    write_atomic(&path, text.as_bytes())?;
    Ok(true)
}
