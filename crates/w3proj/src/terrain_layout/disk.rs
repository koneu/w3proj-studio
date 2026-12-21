//! Reading and writing a split project's files.

use super::*;

// ---- project files ----

pub(super) fn key<'a>(files: &'a BTreeMap<String, Vec<u8>>, name: &str) -> Option<&'a String> {
    files.keys().find(|k| k.eq_ignore_ascii_case(name))
}

pub(super) fn under_dir(path: &str) -> bool {
    FOLDER.holds(path)
}

/// Which layout a project has, from its `terrain.json` (if there) and whether a flat terrain file
/// is there. Without a flat file, a `terrain.json` makes it the split layout, whatever it holds (one
/// that can't be read is then an error when it is read, never a map without terrain). Next to a flat
/// terrain, a `terrain.json` of this format is an error (both layouts), any other a file of the
/// map's own (an import).
pub(super) fn decide(layout_file: Option<&[u8]>, flat: bool) -> Result<bool> {
    let Some(bytes) = layout_file else { return Ok(false) };
    if !flat {
        return Ok(true);
    }
    let format = serde_json::from_slice::<Value>(bytes).ok().and_then(|v| v.get("format").and_then(Value::as_str).map(str::to_string));
    if format.is_some_and(|f| f.starts_with("w3proj.terrain/")) {
        return Err(Error::Project(format!(
            "the project has both terrain layouts, map/{FLAT_FILE} (or {FLAT_RAW}) and map/{LAYOUT_FILE}: keep one (`w3proj terrain merge` or `split` makes one from the other)"
        )));
    }
    Ok(false)
}

/// Whether the project files (relative to `map/`) are in the split layout (`decide`).
pub fn is_split(files: &BTreeMap<String, Vec<u8>>) -> Result<bool> {
    let flat = key(files, FLAT_FILE).is_some() || key(files, FLAT_RAW).is_some();
    decide(files.get(LAYOUT_FILE).map(Vec::as_slice), flat)
}

/// Whether the project whose `map/` folder this is has the split layout (`decide`). A layout file
/// that is there but can't be read is an error.
pub fn is_split_on_disk(map_dir: &Path) -> Result<bool> {
    let bytes = match fs::read(map_dir.join(LAYOUT_FILE)) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(Error::Project(format!("map/{LAYOUT_FILE} can't be read: {e}"))),
    };
    let mut flat = false;
    for name in [FLAT_FILE, FLAT_RAW] {
        flat |= map_dir.join(name).try_exists().map_err(|e| Error::Project(format!("map/{name} can't be checked: {e}")))?;
    }
    decide(Some(&bytes), flat)
}

/// How many subterrains the project whose `map/` folder this is has, from its layout file alone; None for a flat
/// project. A layout file that can't be read is an error.
pub fn subterrain_count(map_dir: &Path) -> Result<Option<usize>> {
    if !is_split_on_disk(map_dir)? {
        return Ok(None);
    }
    Ok(Some(layout_of(map_dir)?.subterrains.len()))
}

/// The whole terrain (war3map.w3e bytes) of split-layout project files.
pub fn assemble(files: &BTreeMap<String, Vec<u8>>) -> Result<Vec<u8>> {
    let bytes = files.get(LAYOUT_FILE).ok_or_else(|| Error::Project(format!("map/{LAYOUT_FILE} is missing")))?;
    let layout = Layout::parse(bytes)?;
    Ok(w3e::write(&assemble_terrain(&layout, &|p| files.get(p).cloned())?))
}

/// The whole terrain of a split project whose `map/` folder this is, every subterrain read whatever the open set
/// (`crate::terrain_open`), as `war3map.w3e.txt` text, with its subterrains: what the seam check looks at. None for a
/// flat project; a layout or ground file that can't be read is an error.
pub fn whole_ground(map_dir: &Path) -> Result<Option<(Vec<u8>, Vec<Subterrain>)>> {
    if !is_split_on_disk(map_dir)? {
        return Ok(None);
    }
    let layout = layout_of(map_dir)?;
    let mut ground = BTreeMap::new();
    read_if_there(map_dir, &layout.subterrains.iter().map(Subterrain::ground_path).collect::<Vec<_>>().iter().map(String::as_str).collect::<Vec<_>>(), &mut ground)?;
    let t = assemble_terrain(&layout, &|p| ground.get(p).cloned())?;
    Ok(Some((w3e::terrain_text(&t)?, layout.subterrains)))
}

/// Project files (relative to `map/`) in the split layout become those of the flat one: the layout's
/// files go, `war3map.w3e.txt` holds the assembled terrain and the flat object files the merged
/// objects. Files of the flat layout stay as they are; one of an object kind the subterrains hold is
/// an error (both layouts). The subterrains' hand-painted pathing (`pathing.txt`, `crate::terrain_pathing`)
/// isn't part of the map: it is read (a damaged one is an error) and left out. Another file under
/// `terrain/` is an error (this version keeps nothing else there). Returns whether the files were in
/// the split layout.
pub fn flatten(files: &mut BTreeMap<String, Vec<u8>>) -> Result<bool> {
    flatten_with(files, true)
}

/// `flatten`; `check_pathing`: the subterrains' `pathing.txt` are read too (the app's view of the terrain leaves that to
/// the Pathing tool's file, so a damaged one doesn't keep the terrain from opening).
pub(super) fn flatten_with(files: &mut BTreeMap<String, Vec<u8>>, check_pathing: bool) -> Result<bool> {
    if !is_split(files)? {
        return Ok(false);
    }
    let layout = Layout::parse(&files[LAYOUT_FILE])?;
    let t = assemble_terrain(&layout, &|p| files.get(p).cloned())?;
    let mut ours: HashSet<String> = layout.subterrains.iter().map(Subterrain::ground_path).collect();
    ours.insert(LAYOUT_FILE.to_string());
    ours.extend(layout.subterrains.iter().map(crate::terrain_pathing::path));
    if check_pathing {
        crate::terrain_pathing::assemble(&layout, &|p| files.get(p).cloned())?;
    }
    for kind in KINDS.into_iter().filter(|k| layout.objects.has(*k)) {
        ours.extend(layout.subterrains.iter().map(|s| s.object_path(kind)));
        if let Some(flat) = key(files, kind.flat()).or_else(|| key(files, kind.raw())) {
            return Err(Error::Project(format!(
                "the project has its {} both in map/{flat} and in map/{DIR}/: keep one (`w3proj terrain merge` makes the flat file)",
                kind.name()
            )));
        }
    }
    if let Some(other) = files.keys().find(|k| under_dir(k) && !ours.contains(*k)) {
        let objects: Vec<&str> = KINDS.iter().filter(|k| layout.objects.has(**k)).map(|k| k.file()).collect();
        return Err(Error::Project(format!(
            "map/{other} isn't part of the terrain layout (map/{DIR}/ holds terrain.json and each subterrain's {GROUND_FILE}{} and {} only)",
            objects.iter().map(|f| format!(", {f}")).collect::<String>(),
            crate::terrain_pathing::FILE
        )));
    }
    let merged = objects::assemble(&layout.objects, &layout.subterrains, &|p| files.get(p).cloned())?;
    files.retain(|k, _| !ours.contains(k));
    files.insert(FLAT_FILE.to_string(), w3e::terrain_text(&t)?);
    files.extend(merged.into_iter().map(|(kind, bytes)| (kind.flat().to_string(), bytes)));
    Ok(true)
}

/// Cuts the flat project files' terrain (`war3map.w3e.txt`) into a new split layout: `rects`, or one
/// subterrain `main` over the whole canvas. The files of the layout replace the flat file. An error leaves `files` as
/// they were (`split_incoming` counts on it).
pub fn split(files: &mut BTreeMap<String, Vec<u8>>, rects: &[Rect]) -> Result<()> {
    if is_split(files)? {
        return Err(Error::Project("the terrain is split already".into()));
    }
    if let Some(k) = FOLDER.first_in(files) {
        return Err(Error::Project(format!("map/{k} is there already (a file of the map's own?): the terrain layout needs map/{DIR}/ to itself")));
    }
    let Some(flat) = key(files, FLAT_FILE).cloned() else {
        return Err(Error::Project(if key(files, FLAT_RAW).is_some() {
            format!("the terrain is kept raw (map/{FLAT_RAW}): only its text form map/{FLAT_FILE} can be split")
        } else {
            format!("map/{FLAT_FILE} is missing: there is no terrain to split")
        }));
    };
    let t = w3e::terrain_from_text(&files[&flat])?;
    let (flats, names) = flat_object_files(files)?;
    let layout = split_terrain(&t, rects, &flats)?;
    files.remove(&flat);
    for name in &names {
        files.remove(name);
    }
    files.extend(layout);
    Ok(())
}

/// For a sync from a map into a project with the split layout: the map's `war3map.w3e.txt` among
/// `files` (relative to `map/`) is cut into the project's subterrains (its `terrain.json` keeps
/// them, its default corner and objects' header; the header follows the map). A flat project's files
/// stay as they are. Errors when the map's terrain can't go into the layout: stored raw, missing,
/// reaching outside the rectangles with other corners than the default, or the map has files of its
/// own under `terrain/`. The subterrains' hand-painted pathing (`pathing.txt`) stays as it is (it isn't
/// in the map). The map's derived files (`crate::derived::FILES`) are taken out of `files` and returned:
/// a split project keeps them in its store (`crate::derived::sync_store`), not in `map/`. A flat
/// project returns none.
pub fn prepare_sync(map_dir: &Path, files: &mut BTreeMap<String, Vec<u8>>) -> Result<BTreeMap<String, Vec<u8>>> {
    if !is_split_on_disk(map_dir)? {
        return split_incoming(map_dir, files);
    }
    let layout = Layout::parse(&fs::read(map_dir.join(LAYOUT_FILE))?)?;
    let pathing: Vec<String> = layout.subterrains.iter().map(crate::terrain_pathing::path).collect();
    if let Some(k) = FOLDER.first_in(files) {
        return Err(Error::Project(format!("the map has a file map/{k}, but the project keeps its terrain in map/{DIR}/: merge the terrain first (`w3proj terrain merge`)")));
    }
    let Some(flat) = key(files, FLAT_FILE).cloned() else {
        return Err(Error::Project(if key(files, FLAT_RAW).is_some() {
            format!("the map's terrain couldn't be read as text, so it can't go into the project's map/{DIR}/: merge the terrain first (`w3proj terrain merge`)")
        } else {
            format!("the map has no terrain (war3map.w3e), so the project's map/{DIR}/ would go: merge the terrain first (`w3proj terrain merge`)")
        }));
    };
    let t = w3e::terrain_from_text(&files[&flat])?;
    let (flats, names) = flat_object_files(files)?;
    // A map whose size or position changed (Map Size in the World Editor): the subterrains and the painted pathing
    // follow as with Studio's own Map Size.
    let moved = [t.width, t.height] != layout.corners() || t.offset != layout.head.offset;
    let mut painted = BTreeMap::new();
    read_if_there(map_dir, &pathing.iter().map(String::as_str).collect::<Vec<_>>(), &mut painted)?;
    let sliced = if moved {
        resized_files(&painted, &layout, &t, &flats, None)
    } else {
        slice_terrain(&t, layout.subterrains, layout.default_corner, layout.doo_header, &flats, None)
    }
    .map_err(|e| {
        Error::Project(format!("the map's terrain and objects don't fit the project's subterrains ({e}): merge the terrain first (`w3proj terrain merge`), then split it again"))
    })?;
    files.remove(&flat);
    for name in &names {
        files.remove(name);
    }
    files.extend(sliced);
    if !moved {
        files.extend(painted);
    }
    Ok(crate::derived::take(files))
}

/// A sync into a project without a terrain layout yet (a new project): the map's terrain and placed objects are cut
/// into one subterrain `main` over the whole canvas (`split`), its derived files taken out for the store, as in a split
/// project. The split layout is the only one a sync writes. The files stay flat, and nothing is returned, where there
/// is nothing to split or it can't be: a flat terrain file still on disk (a project `flat_on_disk` couldn't convert),
/// a map without terrain (a campaign), a terrain kept raw, files of the map's own under `terrain/`.
/// Whether `prepare_sync` and `split` read the bytes of the file at `path` (relative to `map/`): the flat terrain, the
/// flat placed objects files and the layout's own files. Of every other file they only look at the name, so a caller
/// that only wants the names they leave can pass those files without their bytes.
pub fn sync_reads(path: &str) -> bool {
    path.eq_ignore_ascii_case(FLAT_FILE)
        || path.eq_ignore_ascii_case(FLAT_RAW)
        || KINDS.iter().any(|k| path.eq_ignore_ascii_case(k.flat()))
        || under_dir(path)
}

pub(super) fn split_incoming(map_dir: &Path, files: &mut BTreeMap<String, Vec<u8>>) -> Result<BTreeMap<String, Vec<u8>>> {
    if flat_on_disk(map_dir)? || key(files, FLAT_FILE).is_none() {
        return Ok(BTreeMap::new());
    }
    // `split` changes nothing when it fails (it checks everything before it takes a file out): no copy of the map's
    // files (its assets) to try it on.
    if split(files, &[]).is_err() {
        return Ok(BTreeMap::new());
    }
    Ok(crate::derived::take(files))
}

/// Whether a project's `map/` folder holds a flat terrain file (text or raw): the layout before the split one became
/// the only one.
pub fn flat_on_disk(map_dir: &Path) -> Result<bool> {
    for name in [FLAT_FILE, FLAT_RAW] {
        if map_dir.join(name).try_exists().map_err(|e| Error::Project(format!("map/{name} can't be checked: {e}")))? {
            return Ok(true);
        }
    }
    Ok(false)
}

pub use crate::folder_codec::write_changed;

/// The split layout's files on disk (relative to `map/`), read; a project without `map/terrain/`
/// gives none.
pub(crate) fn read_layout_files(map_dir: &Path) -> Result<Files> {
    FOLDER.read_disk(map_dir)
}

/// What `split_project` and `merge_project` did, relative to the project.
#[derive(Debug, Default, serde::Serialize)]
pub struct Converted {
    pub written: Vec<String>,
    pub removed: Vec<String>,
    /// A line for the user, when the conversion left something alone on purpose (a hand-edited `AGENTS.md`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// The conversion changed what the project's `AGENTS.md` says about the terrain: a file that is still one of the
/// generated texts becomes the text of the new layout, any other file is left alone and `done.note` says so. Nothing
/// can fail the conversion here: it is done already.
pub(super) fn refresh_agent_file(project: &Path, done: &mut Converted) {
    use crate::agent_file::{refresh, Refresh};
    let kind = match crate::agent_file::Kind::of(project) {
        Ok(k) => k,
        Err(e) => {
            done.note = Some(format!("{} not checked: {e}", crate::agent_file::FILE));
            return;
        }
    };
    match refresh(project, kind) {
        Ok(Refresh::Updated) => done.written.push(crate::agent_file::FILE.to_string()),
        Ok(Refresh::Edited) => {
            done.note = Some(format!("{} was edited by hand, so it was left alone: it may still describe the old terrain layout", crate::agent_file::FILE))
        }
        Ok(Refresh::Absent | Refresh::Current) => {}
        Err(e) => done.note = Some(format!("{} not updated: {e}", crate::agent_file::FILE)),
    }
}

/// Whether the derived files' record (`crate::derived`) said they follow the sources: then they
/// still do after a conversion (the terrain is the same), and the record is made again for the new
/// file names.
pub(super) fn derived_fresh(project: &Path) -> Result<bool> {
    Ok(crate::derived::check(project)? == crate::derived::Freshness::Fresh)
}

/// `.gitignore` gets the derived files' store and record (`crate::derived::IGNORED`); the path written, if it changed.
pub(super) fn ignore_store(project: &Path, lines: &[&str]) -> Result<Option<String>> {
    Ok(crate::derived::ensure_lines(project, lines)?.then(|| ".gitignore".to_string()))
}

/// Moves `.w3proj/pathing.json` to `backup` (in `build/`, made when it isn't there).
pub(super) fn move_to_backup(project: &Path, backup: &Path) -> Result<()> {
    if let Some(dir) = backup.parent() {
        fs::create_dir_all(dir)?;
    }
    Ok(fs::rename(crate::terrain_pathing::json_path(project), backup)?)
}

/// Splits a flat project's terrain and placed objects into `map/terrain/` (`split`): the layout's
/// files are written first, then `map/war3map.w3e.txt` and the flat object files go. Nothing is
/// written when the split can't be lossless. An object file packed raw stays where it is.
///
/// The derived files (`crate::derived::FILES`) move from `map/` into the store `build/derived/`, which
/// `.gitignore` then ignores with the record `build/derived-from.json` (still valid: the sources are
/// the same terrain). The Pathing tool's `.w3proj/pathing.json` goes into the subterrains' `pathing.txt`
/// (`crate::terrain_pathing`) and is kept as `build/pathing.json.bak`; one that can't go there
/// refuses the split.
pub fn split_project(project: &Path, rects: &[Rect]) -> Result<Converted> {
    crate::derived::move_local(project)?;
    let _one = FLAT_WRITES.lock().unwrap_or_else(|e| e.into_inner());
    let SplitPlan { files, before, pathing_json, .. } = split_plan(project, rects)?;
    let map_dir = project.join(crate::project::MAP_DIR);
    let fresh = derived_fresh(project)?;
    let backup = pathing_json.as_ref().map(|_| crate::terrain_pathing::backup_path(project)).transpose()?;
    let written = write_changed(&map_dir, &files)?;
    let removed: Vec<&String> = before.iter().filter(|n| !files.contains_key(*n)).collect();
    for name in &removed {
        fs::remove_file(map_dir.join(name))?;
    }
    let at = |p: &String| format!("{}/{p}", crate::project::MAP_DIR);
    let mut done = Converted { written: written.iter().map(at).collect(), removed: removed.into_iter().map(at).collect(), ..Default::default() };
    let store = crate::derived::STORE_DIR.join("/");
    for name in crate::derived::into_store(project)? {
        done.removed.push(at(&name));
        done.written.push(format!("{store}/{name}"));
    }
    if let Some(backup) = backup {
        move_to_backup(project, &backup)?;
        done.removed.push(crate::terrain_pathing::JSON_NAME.to_string());
        done.written.push(format!("build/{}", backup.file_name().unwrap_or_default().to_string_lossy()));
    }
    done.written.extend(ignore_store(project, &crate::derived::IGNORED)?);
    if fresh {
        crate::derived::record_now(project)?;
    }
    refresh_agent_file(project, &mut done);
    Ok(done)
}

/// What a split of a flat project into `rects` makes, before anything is written: the flat files read (`old`), the
/// layout's files (`files`, the pathing overrides sliced in), the flat files there were (`before`), the Pathing tool's
/// `.w3proj/pathing.json` if there is one. Everything that refuses a split refuses here.
pub(super) struct SplitPlan {
    pub(super) old: BTreeMap<String, Vec<u8>>,
    pub(super) files: BTreeMap<String, Vec<u8>>,
    before: Vec<String>,
    pathing_json: Option<Vec<u8>>,
}

pub(super) fn split_plan(project: &Path, rects: &[Rect]) -> Result<SplitPlan> {
    let manifest = crate::project::Manifest::load(project)?;
    let packed_raw = |name: &str| manifest.pack.raw.iter().any(|r| r.eq_ignore_ascii_case(name));
    if packed_raw(FLAT_FILE) {
        return Err(Error::Project(format!("map/{FLAT_FILE} is packed raw (w3proj.toml [pack] raw): it isn't the map's terrain text")));
    }
    let map_dir = project.join(crate::project::MAP_DIR);
    if is_split_on_disk(&map_dir)? {
        return Err(Error::Project("the terrain is split already".into()));
    }
    let mut files = read_layout_files(&map_dir)?;
    read_if_there(&map_dir, &[FLAT_FILE, FLAT_RAW], &mut files)?;
    let object_names: Vec<&str> = KINDS.iter().map(|k| k.flat()).filter(|n| !packed_raw(n)).collect();
    read_if_there(&map_dir, &object_names, &mut files)?;
    let before: Vec<String> = [FLAT_FILE].into_iter().chain(object_names).filter(|n| files.contains_key(*n)).map(str::to_string).collect();
    let old = files.clone();
    split(&mut files, rects)?;
    // Everything that could refuse, before anything is written.
    let pathing_json = crate::terrain_pathing::read_json(project)?;
    if let Some(json) = &pathing_json {
        let layout = Layout::parse(&files[LAYOUT_FILE])?;
        let sliced = crate::terrain_pathing::slice(json, &layout).map_err(|e| Error::Project(format!("{e}: fix or move away {} first", crate::terrain_pathing::JSON_NAME)))?;
        files.extend(sliced);
    }
    crate::derived::can_move(project, true)?;
    Ok(SplitPlan { old, files, before, pathing_json })
}

/// Merges a split project's terrain and objects back into `map/war3map.w3e.txt` and the flat object
/// files (`flatten`): those are written first, then the layout's files go. The subterrains' `pathing.txt`
/// become `.w3proj/pathing.json` again (none: no file), the store's derived files go back into `map/`
/// (`.gitignore` keeps ignoring the store, which a flat project doesn't have).
pub fn merge_project(project: &Path) -> Result<Converted> {
    crate::derived::move_local(project)?;
    let _one = FLAT_WRITES.lock().unwrap_or_else(|e| e.into_inner());
    let map_dir = project.join(crate::project::MAP_DIR);
    if !is_split_on_disk(&map_dir)? {
        return Err(Error::Project(format!("the terrain isn't split (there is no map/{LAYOUT_FILE})")));
    }
    let mut files = read_layout_files(&map_dir)?;
    let layout_paths: Vec<String> = files.keys().cloned().collect();
    // Flat object files already there: kept when the subterrains don't hold that kind, else both
    // layouts (an error).
    let flat_names: Vec<&str> = KINDS.iter().flat_map(|k| [k.flat(), k.raw()]).collect();
    read_if_there(&map_dir, &flat_names, &mut files)?;
    let fresh = derived_fresh(project)?;
    // Everything that could refuse, before anything is written: the pathing overrides read, no pathing.json in the way,
    // the derived files movable.
    let layout = Layout::parse(&files[LAYOUT_FILE])?;
    let pathing = crate::terrain_pathing::assemble(&layout, &|p| files.get(p).cloned())?;
    if pathing.is_some() && crate::terrain_pathing::read_json(project)?.is_some() {
        return Err(Error::Project(format!(
            "{} is there besides the subterrains' {}: move it away first (the merge writes the overrides there)",
            crate::terrain_pathing::JSON_NAME,
            crate::terrain_pathing::FILE
        )));
    }
    crate::derived::can_move(project, false)?;
    flatten(&mut files)?;
    let written = write_changed(&map_dir, &files)?;
    let at = |p: &String| format!("{}/{p}", crate::project::MAP_DIR);
    let mut done = Converted { written: written.iter().map(at).collect(), removed: layout_paths.iter().map(at).collect(), ..Default::default() };
    if let Some(json) = &pathing {
        crate::project::write_atomic(&crate::terrain_pathing::json_path(project), json)?;
        done.written.push(crate::terrain_pathing::JSON_NAME.to_string());
    }
    FOLDER.remove_stale(&map_dir, &layout_paths, &Files::new())?;
    FOLDER.remove_empty(&map_dir, None);
    let store = crate::derived::STORE_DIR.join("/");
    for name in crate::derived::out_of_store(project)? {
        done.removed.push(format!("{store}/{name}"));
        done.written.push(at(&name));
    }
    done.written.extend(ignore_store(project, &crate::derived::IGNORED)?);
    if fresh {
        crate::derived::record_now(project)?;
    }
    refresh_agent_file(project, &mut done);
    Ok(done)
}

