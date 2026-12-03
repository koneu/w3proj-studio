//! The generated map script: its store and its record.

use super::*;

// ---- the map script (`crate::trigger_layout` "script": "generated") ----
//
// A generated script isn't tracked in git: it lives in the store `build/derived/` (war3map.j or war3map.lua), and the
// record's `script` group says what it was made from (`script_sources`). Studio's generator writes it (it needs the
// game's data); a pack outside the app takes it only when the record says it follows its sources.

/// The map script's names (`build/derived/` or `map/`).
pub const SCRIPT_FILES: [&str; 2] = ["war3map.j", "war3map.lua"];

/// The record of the script Studio wrote last (app/src/lib/script/guard.ts SCRIPT_STAMP): its hash (`script_hash`).
pub const SCRIPT_STAMP: &str = "build/generated-script";

/// guard.ts scriptHash: FNV-1a over the text's UTF-16 code units, as 8 hex digits.
pub fn script_hash(text: &str) -> String {
    let mut h: u32 = 0x811c_9dc5;
    for unit in text.encode_utf16() {
        h = (h ^ u32::from(unit)).wrapping_mul(0x0100_0193);
    }
    format!("{h:08x}")
}

/// The hash `SCRIPT_STAMP` holds; None when it isn't there or can't be read (nothing then is taken for Studio's).
pub fn script_stamp(project: &Path) -> Option<String> {
    fs::read(project.join(SCRIPT_STAMP)).ok().map(|b| String::from_utf8_lossy(&b).trim().to_string())
}

/// The map script files in the project's store: name → bytes. One that is there and can't be read is an error.
pub fn read_script_store(project: &Path) -> Result<BTreeMap<String, Vec<u8>>> {
    let dir = store_dir(project);
    let mut out = BTreeMap::new();
    let entries = match fs::read_dir(&dir) {
        Ok(e) => e,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(out),
        Err(e) => return Err(Error::Project(format!("{} can't be read: {e}", STORE_DIR.join("/")))),
    };
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if !SCRIPT_FILES.iter().any(|s| s.eq_ignore_ascii_case(&name)) || !entry.file_type()?.is_file() {
            continue;
        }
        let bytes = fs::read(entry.path()).map_err(|e| Error::Project(format!("{}/{name} can't be read: {e}", STORE_DIR.join("/"))))?;
        out.insert(name, bytes);
    }
    Ok(out)
}

/// Makes the store hold `script` (name, bytes) as the map script and no other; None removes the one there.
pub fn sync_script_store(project: &Path, script: Option<(&str, &[u8])>) -> Result<()> {
    let dir = store_dir(project);
    for (name, _) in read_script_store(project)? {
        if script.is_none_or(|(n, _)| n != name) {
            fs::remove_file(dir.join(&name))?;
        }
    }
    if let Some((name, bytes)) = script {
        fs::create_dir_all(&dir)?;
        crate::project::write_if_changed(&dir.join(name), bytes)?;
    }
    let _ = fs::remove_dir(&dir);
    Ok(())
}

/// Whether a file name under `map/` is one the map script is made from (guard.ts SCRIPT_INPUTS: the map's info, object
/// data, placed objects, regions, cameras, sounds, strings, raw or as JSON; the map preferences, whose Enable JassHelper
/// decides whether JassHelper compiles the script; any case).
pub(super) fn is_script_input(name: &str) -> bool {
    let l = name.to_ascii_lowercase();
    if l == "war3mapextra.txt" {
        return true;
    }
    let l = l.strip_suffix(".json").unwrap_or(&l);
    const EXT: [&str; 14] = ["wtg", "wct", "wts", "w3i", "w3r", "w3c", "w3s", "w3l", "doo", "w3e", "w3u", "w3t", "w3a", "w3b"];
    match l.split_once('.') {
        Some(("war3map", ext)) => EXT.contains(&ext),
        Some(("war3mapunits", "doo")) => true,
        Some(("war3mapskin", ext)) => ["w3u", "w3a", "w3b"].contains(&ext),
        _ => false,
    }
}

/// The map script's sources as they are now: `SCRIPT_INPUTS` under `map/` and every file under `map/triggers/` and
/// `map/terrain/`, and the object data's under `map/objects/` (name under `map/` → fingerprint). One that is there but
/// can't be read is an error.
pub fn script_sources(project: &Path) -> Result<Sources> {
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
        if !is_script_input(&name) || !entry.file_type()?.is_file() {
            continue;
        }
        let bytes = fs::read(entry.path()).map_err(|e| Error::Project(format!("{MAP_DIR}/{name} can't be read: {e}")))?;
        out.insert(name, fingerprint(&bytes));
    }
    for folder in [crate::trigger_layout::FOLDER, crate::terrain_layout::FOLDER, crate::object_layout::FOLDER] {
        for path in folder.paths(&map)? {
            let bytes = crate::folder_codec::read(&map, &path)?;
            out.insert(path, fingerprint(&bytes));
        }
    }
    Ok(out)
}

/// The script's sources as the app records them before generating from what it has loaded: `script_sources`, and while
/// subterrains are closed (`crate::terrain_open`) `CLOSED_KEY` with how many, so `check_script` takes the script for one
/// made from part of the map (the placed objects of the closed ones are missing from it) whatever else matches.
pub fn script_sources_open(project: &Path) -> Result<Sources> {
    let mut out = script_sources(project)?;
    let map = project.join(MAP_DIR);
    if crate::terrain_layout::is_split_on_disk(&map)? {
        let bytes = fs::read(map.join(crate::terrain_layout::DIR).join("terrain.json")).map_err(|e| Error::Project(format!("map/{} can't be read: {e}", crate::terrain_layout::LAYOUT_FILE)))?;
        let layout = crate::terrain_layout::Layout::parse(&bytes)?;
        if let Some(partial) = crate::terrain_open::of_map_dir(&map, &layout)? {
            out.insert(CLOSED_KEY.to_string(), partial.closed_count().to_string());
        }
    }
    Ok(out)
}

/// Records that the generated map script in the store follows `sources` (`script_sources`, taken before it was made);
/// the record's other group stays.
pub fn record_script(project: &Path, sources: &Sources) -> Result<()> {
    write_group(project, "script", Some(sources), Absent::Keep)
}

/// Records the script's sources as they are now.
pub fn record_script_now(project: &Path) -> Result<()> {
    record_script(project, &script_sources(project)?)
}

/// Removes the script's group from the record (the script is a tracked file again).
pub fn clear_script_record(project: &Path) -> Result<()> {
    match fs::read(project.join(STAMP_FILE)) {
        Ok(b) if parse(&b, true).is_some_and(|g| g.is_some()) => write_group(project, "script", None, Absent::Keep),
        _ => Ok(()),
    }
}

/// Whether the generated map script follows its sources (`check`, for the record's `script` group).
pub fn check_script(project: &Path) -> Result<Freshness> {
    check_group(project, true, &script_sources)
}
