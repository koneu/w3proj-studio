//! The flat files a split project stands for, and the Pathing tool's file (the app's file layer).

use super::*;

// ---- the flat files a split project stands for (the app's file layer) ----

/// The flat files (relative to `map/`) the split layout stands for: the app reads and writes these names in either
/// layout (`flat_views`, `read_flat`, `write_flat`), so its code knows one layout only.
pub const FLAT_NAMES: [&str; 4] = [FLAT_FILE, "war3map.doo.json", "war3mapUnits.doo.json", "war3map.w3r.json"];

/// One flat file a split project stands for, and the layout's files (relative to `map/`) it is made from: what
/// changes it when it changes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FlatView {
    pub name: &'static str,
    pub sources: Vec<String>,
}

/// The flat files a project's `map/` folder stands for: None in the flat layout. The terrain is made from
/// `terrain.json` and every file under `map/terrain/` that isn't an object file of a kind the subterrains hold or a
/// subterrain's `pathing.txt` (a stray file there changes it too: reading it then says why); each object kind in `objects` from
/// `terrain.json` and its subterrains' files. A `terrain.json` that can't be read gives the terrain alone, made
/// from every file under `map/terrain/`: reading it says what is wrong, rather than the map losing its terrain.
pub fn flat_views(map_dir: &Path) -> Result<Option<Vec<FlatView>>> {
    if !is_split_on_disk(map_dir)? {
        return Ok(None);
    }
    let all: Vec<String> = FOLDER.paths(map_dir)?;
    let layout = match fs::read(map_dir.join(LAYOUT_FILE)).map_err(Error::from).and_then(|b| Layout::parse(&b)) {
        Ok(l) => l,
        Err(_) => return Ok(Some(vec![FlatView { name: FLAT_FILE, sources: all }])),
    };
    let kinds: Vec<Kind> = KINDS.into_iter().filter(|k| layout.objects.has(*k)).collect();
    // With subterrains closed, the files of the open and halo ones only (a closed one's are never read, and its changes
    // don't change what the app sees); one that can't be told (a damaged choice) lists them all, and reading says why.
    let partial = crate::terrain_open::of_map_dir(map_dir, &layout).ok().flatten();
    let loaded = |i: usize| partial.as_ref().is_none_or(|p| p.loaded(i));
    let closed_dirs: Vec<String> = layout.subterrains.iter().enumerate().filter(|(i, _)| !loaded(*i)).map(|(_, s)| format!("{DIR}/{}/", s.folder)).collect();
    // The objects' files and the hand-painted pathing (`.w3proj/pathing.json`'s, not the terrain's).
    let mut objects: HashSet<String> = kinds.iter().flat_map(|k| layout.subterrains.iter().map(|s| s.object_path(*k))).collect();
    objects.extend(layout.subterrains.iter().map(crate::terrain_pathing::path));
    let ground = all.into_iter().filter(|p| !objects.contains(p) && !closed_dirs.iter().any(|d| p.starts_with(d.as_str())));
    // The choice itself: changing it changes what the flat files hold.
    let choice = format!("../{}", crate::terrain_open::NAME);
    let mut out = vec![FlatView { name: FLAT_FILE, sources: ground.chain(std::iter::once(choice.clone())).collect() }];
    for kind in kinds {
        let subs = layout.subterrains.iter().enumerate().filter(|(i, _)| loaded(*i)).map(|(_, s)| s.object_path(kind));
        let sources = std::iter::once(LAYOUT_FILE.to_string()).chain(subs).chain(std::iter::once(choice.clone())).collect();
        out.push(FlatView { name: kind.flat(), sources });
    }
    Ok(Some(out))
}

/// The layout's files and the flat object files beside them, read, then assembled into the flat files (`flatten`).
pub(super) fn read_flat_files(map_dir: &Path) -> Result<BTreeMap<String, Vec<u8>>> {
    let mut files = read_layout_files(map_dir)?;
    let flat_names: Vec<&str> = KINDS.iter().flat_map(|k| [k.flat(), k.raw()]).collect();
    read_if_there(map_dir, &flat_names, &mut files)?;
    if !flatten_with(&mut files, false)? {
        return Err(Error::Project(format!("the terrain isn't split (there is no map/{LAYOUT_FILE})")));
    }
    Ok(files)
}

/// The flat file `name` (one of `FLAT_NAMES`) of a split project's `map/` folder, assembled from the subterrains: the
/// bytes `w3proj terrain merge` would write. Only that file's sources are read (the terrain's ground files, or one
/// kind's object files; `flat_views`), and the names under `map/terrain/` checked as `flatten` checks them. Anything
/// those files have wrong is an error, never an empty file.
pub fn read_flat(map_dir: &Path, name: &str) -> Result<Vec<u8>> {
    let not_held = || Error::Project(format!("map/{name} isn't one the split terrain holds (map/{LAYOUT_FILE})"));
    if let Some((layout, p)) = partial_of(map_dir)? {
        return crate::terrain_open::read_flat_one(map_dir, &layout, &p, name)?.ok_or_else(not_held);
    }
    let layout = match fs::read(map_dir.join(LAYOUT_FILE)) {
        Ok(bytes) => Layout::parse(&bytes)?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Err(Error::Project(format!("the terrain isn't split (there is no map/{LAYOUT_FILE})")));
        }
        Err(e) => return Err(Error::Project(format!("map/{LAYOUT_FILE} can't be read: {e}"))),
    };
    crate::terrain_open::check_names(map_dir, &layout)?;
    let mut files = BTreeMap::new();
    if name == FLAT_FILE {
        let ground: Vec<String> = layout.subterrains.iter().map(Subterrain::ground_path).collect();
        read_if_there(map_dir, &ground.iter().map(String::as_str).collect::<Vec<_>>(), &mut files)?;
        return w3e::terrain_text(&assemble_terrain(&layout, &|p| files.get(p).cloned())?);
    }
    if let Some(kind) = KINDS.into_iter().find(|k| k.flat() == name && layout.objects.has(*k)) {
        let paths: Vec<String> = layout.subterrains.iter().map(|s| s.object_path(kind)).collect();
        read_if_there(map_dir, &paths.iter().map(String::as_str).collect::<Vec<_>>(), &mut files)?;
        let mut merged = objects::assemble_only(&layout.objects, &layout.subterrains, [0.0, 0.0], &|_| Some(true), &|_| true, &|p| files.get(p).cloned(), Some(kind))?;
        return merged.remove(&kind).ok_or_else(not_held);
    }
    // A kind the subterrains don't hold: its flat file beside the layout, as it is.
    if KINDS.iter().any(|k| !layout.objects.has(*k) && (k.flat() == name || k.raw() == name)) {
        read_if_there(map_dir, &[name], &mut files)?;
    }
    files.remove(name).ok_or_else(not_held)
}

/// The layout of a split project's `map/` folder (read and checked).
pub(super) fn layout_of(map_dir: &Path) -> Result<Layout> {
    Layout::parse(&fs::read(map_dir.join(LAYOUT_FILE)).map_err(|e| Error::Project(format!("map/{LAYOUT_FILE} can't be read: {e}")))?)
}

/// A split project's layout and partial load (`crate::terrain_open`) when some of its subterrains are closed; None when
/// all are open. A layout or choice that can't be read is an error.
pub(super) fn partial_of(map_dir: &Path) -> Result<Option<(Layout, crate::terrain_open::Partial)>> {
    if !is_split_on_disk(map_dir)? {
        return Ok(None);
    }
    let layout = layout_of(map_dir)?;
    Ok(crate::terrain_open::of_map_dir(map_dir, &layout)?.map(|p| (layout, p)))
}

/// One write of a split project's files at a time (`write_flat`, `split_project`, `merge_project`): each reads what
/// the others left, so none puts back what another just wrote.
pub(super) static FLAT_WRITES: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Writes the flat file `name` (one of `FLAT_NAMES`) of a split project: the files it stands for as they are now with
/// `bytes` in its place, sliced into the project's subterrains (`terrain.json` keeps them, its default corner and
/// objects' header follow the content). Only files whose bytes changed are written; the paths written (relative to
/// `map/`). The corners outside every subterrain all holding one new value is a new default corner
/// (`followed_default`). Nothing is written when the content can't go into the layout as it is: corners outside every
/// subterrain that differ from each other, content that doesn't parse or come back the same.
pub fn write_flat(map_dir: &Path, name: &str, bytes: &[u8]) -> Result<Vec<String>> {
    let _one = FLAT_WRITES.lock().unwrap_or_else(|e| e.into_inner());
    // An object kind the subterrains don't hold yet (the map had none at split time, or an older version left its flat
    // file beside the layout): it goes into the subterrains now (`adopt_kind`), whatever is open.
    if let Some(kind) = KINDS.into_iter().find(|k| k.flat() == name) {
        let layout = layout_of(map_dir)?;
        if !layout.objects.has(kind) {
            return adopt_kind(map_dir, layout, kind, bytes);
        }
    }
    // Some subterrains closed: only the open ones' files are written (crate::terrain_open::write_flat).
    if let Some((mut layout, p)) = partial_of(map_dir)? {
        let files = crate::terrain_open::write_flat(map_dir, &mut layout, &p, name, bytes)?;
        return write_changed(map_dir, &files);
    }
    let layout = layout_of(map_dir)?;
    let mut files = read_flat_files(map_dir)?;
    if !files.contains_key(name) {
        return Err(Error::Project(format!("map/{name} isn't one the split terrain holds (map/{LAYOUT_FILE})")));
    }
    let mut layout = layout;
    // A creation number new in this write that lies above every id range: the range Studio's allocator took for it
    // once its subterrain's were full, recorded now (`crate::terrain_ids::record_new`).
    if let Some(kind) = KINDS.into_iter().find(|k| k.flat() == name && layout.objects.has(*k)) {
        let offset = layout.head.offset;
        let old: HashSet<u32> = objects::flat_numbers(kind, &files[name], offset)?.into_iter().map(|(n, _, _)| n).collect();
        let new: Vec<(u32, usize)> = objects::flat_numbers(kind, bytes, offset)?
            .into_iter()
            .filter(|(n, _, _)| !old.contains(n))
            .map(|(n, x, y)| (n, objects::owner(&layout.subterrains, offset, x, y)))
            .collect();
        crate::terrain_ids::record_new(&mut layout.subterrains, new);
    }
    files.insert(name.to_string(), bytes.to_vec());
    let t = w3e::terrain_from_text(&files[FLAT_FILE])?;
    let flats: Flats = KINDS.into_iter().filter(|k| layout.objects.has(*k)).map(|k| (k, files[k.flat()].clone())).collect();
    if [t.width, t.height] == layout.corners() && t.offset == layout.head.offset {
        let default_corner = followed_default(&t, &layout.subterrains, layout.default_corner);
        let sliced = slice_terrain(&t, layout.subterrains, default_corner, layout.doo_header, &flats, Some(&layout.objects.twice))?;
        return write_changed(map_dir, &sliced);
    }
    // Map Size: the canvas grows or shrinks; what no subterrain holds any more goes. The layout's files as on disk
    // (the flat files above were assembled from them, which took them out), for the pathing overrides and what goes.
    let old_files = read_layout_files(map_dir)?;
    let sliced = resized_files(&old_files, &layout, &t, &flats, Some(&layout.objects.twice))?;
    let written = write_changed(map_dir, &sliced)?;
    // The old layout's files the new one doesn't have (a subterrain cut away, overrides cut off) go.
    FOLDER.remove_stale(map_dir, old_files.keys(), &sliced)?;
    let new_layout = Layout::parse(&sliced[LAYOUT_FILE])?;
    for s in &layout.subterrains {
        if !new_layout.subterrains.iter().any(|n| n.folder == s.folder) {
            FOLDER.remove_empty(map_dir, Some(&s.folder));
        }
    }
    Ok(written)
}

/// The default corner a write of the whole terrain `t` over the same canvas stores: the one value the corners outside
/// every subterrain of `subs` all hold now, which is how the default corner changes (the Terrain Settings tab sets those
/// corners; they are what the default corner stands for), else `old`: no corner is uncovered (the default fills none),
/// or the uncovered corners differ, which `slice_terrain` then refuses.
pub(super) fn followed_default(t: &Terrain, subs: &[Subterrain], old: Corner) -> Corner {
    let mut covered = vec![false; t.corners.len()];
    for s in subs {
        for row in s.y..(s.y + s.h).min(t.height) {
            let (a, b) = (row * t.width + s.x.min(t.width), row * t.width + (s.x + s.w).min(t.width));
            covered[a..b].fill(true);
        }
    }
    let mut uncovered = t.corners.iter().zip(&covered).filter(|(_, c)| !**c).map(|(corner, _)| *corner);
    match uncovered.next() {
        Some(first) if first != old && uncovered.all(|c| c == first) => first,
        _ => old,
    }
}

/// Whether the flat object file `name` of a split project's `map/` folder is one of a kind its subterrains don't hold
/// yet, so that a write of it goes into them (`write_flat`, `adopt_kind`) rather than beside the layout: false for any
/// other name, a flat project, a layout that can't be read (the write says why) and a kind kept raw (`map/war3map.w3r`
/// and the like stay where they are).
pub fn adopts(map_dir: &Path, name: &str) -> Result<bool> {
    let Some(kind) = KINDS.into_iter().find(|k| k.flat().eq_ignore_ascii_case(name)) else { return Ok(false) };
    if !is_split_on_disk(map_dir)? {
        return Ok(false);
    }
    let Ok(layout) = layout_of(map_dir) else { return Ok(false) };
    let raw = map_dir.join(kind.raw()).try_exists().map_err(|e| Error::Project(format!("map/{} can't be checked: {e}", kind.raw())))?;
    Ok(!layout.objects.has(kind) && !raw)
}

/// The first write of an object kind the split project's subterrains don't hold (`write_flat`): the flat content
/// `bytes` is cut into every subterrain by position (`terrain_objects::slice`, the rules of the kinds there were), the
/// kind joins `terrain.json`'s `objects` (and `dooHeader` follows the placement files), a new creation number above
/// every id range records its range as any write does. A flat file of the kind still beside the layout (written by an
/// older version) goes once its content is in the subterrains: the numbers it held twice stay allowed, a new duplicate
/// is refused. The other kinds and the ground aren't touched, so it works with subterrains closed too. Nothing is
/// written when it refuses (a kind kept raw, content that doesn't parse or come back the same). The paths written.
pub(super) fn adopt_kind(map_dir: &Path, mut layout: Layout, kind: Kind, bytes: &[u8]) -> Result<Vec<String>> {
    let raw = map_dir.join(kind.raw());
    if raw.try_exists().map_err(|e| Error::Project(format!("map/{} can't be checked: {e}", kind.raw())))? {
        return Err(Error::Project(format!("map/{} is kept raw: its {} can't go into map/{DIR}/", kind.raw(), kind.name())));
    }
    let flat_path = map_dir.join(kind.flat());
    let legacy = match fs::read(&flat_path) {
        Ok(b) => Some(b),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(Error::Project(format!("map/{} can't be read: {e}", kind.flat()))),
    };
    let offset = layout.head.offset;
    let subs_before = layout.subterrains.clone();
    let old: HashSet<u32> = match &legacy {
        Some(b) => objects::flat_numbers(kind, b, offset)?.into_iter().map(|(n, _, _)| n).collect(),
        None => HashSet::new(),
    };
    let new: Vec<(u32, usize)> = objects::flat_numbers(kind, bytes, offset)?
        .into_iter()
        .filter(|(n, _, _)| !old.contains(n))
        .map(|(n, x, y)| (n, objects::owner(&layout.subterrains, offset, x, y)))
        .collect();
    crate::terrain_ids::record_new(&mut layout.subterrains, new);
    // The numbers the old flat file already held twice are the map's own (as an import's); none other may be.
    let mut kept = layout.objects.twice.clone();
    kept.remove(&kind);
    if let Some(b) = &legacy {
        let (h, _) = objects::slice(&Flats::from([(kind, b.clone())]), &subs_before, offset, None)?;
        if let Some(t) = h.twice.get(&kind) {
            kept.insert(kind, t.clone());
        }
    }
    let (heads, mut files) = objects::slice(&Flats::from([(kind, bytes.to_vec())]), &layout.subterrains, offset, Some(&kept))?;
    let before = layout.objects.clone();
    match kind {
        Kind::Doodads => layout.objects.doodads = heads.doodads.clone(),
        Kind::Units => layout.objects.units = heads.units.clone(),
        Kind::Regions => layout.objects.regions = heads.regions,
    }
    match heads.twice.get(&kind) {
        Some(t) => layout.objects.twice.insert(kind, t.clone()),
        None => layout.objects.twice.remove(&kind),
    };
    layout.doo_header = layout.objects.doo_header().or(layout.doo_header);
    files.insert(LAYOUT_FILE.to_string(), layout.to_json()?);
    // Never store what can't be read back as it was: the new kind gives `bytes` again, every other kind what it gave.
    let disk = read_layout_files(map_dir)?;
    let read = Layout::parse(&files[LAYOUT_FILE])?;
    let get_new = |p: &str| files.get(p).or_else(|| disk.get(p)).cloned();
    let get_old = |p: &str| disk.get(p).cloned();
    let merged = objects::assemble_twice_ok(&read.objects, &read.subterrains, &get_new)?;
    let was = objects::assemble_twice_ok(&before, &subs_before, &get_old)?;
    if !merged.get(&kind).is_some_and(|m| objects::same(bytes, m)) {
        return Err(Error::Format(format!("map/{} doesn't come back from the subterrains as it was (it isn't in the form unpack writes?), so it can't go into them (nothing was written)", kind.flat())));
    }
    for (k, b) in &was {
        if merged.get(k) != Some(b) {
            return Err(Error::Format(format!("map/{} wouldn't come back the same once the {} join the subterrains (nothing was written)", k.flat(), kind.name())));
        }
    }
    let written = write_changed(map_dir, &files)?;
    if legacy.is_some() {
        fs::remove_file(&flat_path).map_err(|e| Error::Project(format!("map/{} is in map/{DIR}/ now but can't be removed: {e}", kind.flat())))?;
    }
    Ok(written)
}

/// Deletes the flat object file `name` of a split project, as a flat project's file is deleted (an undo of the first
/// region's add, say): its kind leaves `terrain.json`'s `objects` and every subterrain's file of it goes (`dooHeader`
/// stays). Refused, nothing changed, for the terrain, with subterrains closed (their objects would go unseen) and when
/// the project can't be read. The paths removed (relative to `map/`).
pub fn delete_flat(map_dir: &Path, name: &str) -> Result<Vec<String>> {
    let _one = FLAT_WRITES.lock().unwrap_or_else(|e| e.into_inner());
    let Some(kind) = KINDS.into_iter().find(|k| k.flat() == name) else {
        return Err(Error::Project(format!("map/{name} isn't a file of its own: the project's terrain is split, and it is made from map/{DIR}/")));
    };
    if let Some((_, p)) = partial_of(map_dir)? {
        return Err(Error::Project(format!(
            "map/{name} can't be deleted while {} of the {} subterrains are closed: their {} would go unseen. Open them with Open Subterrains… first",
            p.closed_count(),
            p.open.len(),
            kind.name()
        )));
    }
    let mut layout = layout_of(map_dir)?;
    // The project as it reads now: the other kinds must read the same afterwards.
    let before = read_flat_files(map_dir)?;
    if !layout.objects.has(kind) {
        return Err(Error::Project(format!("map/{name} isn't there")));
    }
    match kind {
        Kind::Doodads => layout.objects.doodads = None,
        Kind::Units => layout.objects.units = None,
        Kind::Regions => layout.objects.regions = None,
    }
    layout.objects.twice.remove(&kind);
    let json = layout.to_json()?;
    let read = Layout::parse(&json)?;
    let disk = read_layout_files(map_dir)?;
    let after = objects::assemble(&read.objects, &read.subterrains, &|p| if p == LAYOUT_FILE { Some(json.clone()) } else { disk.get(p).cloned() })?;
    for k in KINDS.into_iter().filter(|k| *k != kind && read.objects.has(*k)) {
        if after.get(&k) != before.get(k.flat()) {
            return Err(Error::Format(format!("map/{} wouldn't read the same without the {} (nothing was changed)", k.flat(), kind.name())));
        }
    }
    write_changed(map_dir, &BTreeMap::from([(LAYOUT_FILE.to_string(), json)]))?;
    let mut removed = Vec::new();
    for s in &layout.subterrains {
        let rel = s.object_path(kind);
        match fs::remove_file(crate::paths::join_rel(map_dir, &rel)) {
            Ok(()) => removed.push(rel),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(Error::Project(format!("map/{rel} can't be removed: {e}"))),
        }
    }
    Ok(removed)
}

/// A terrain after Map Size (`change`: tiles added to the west, east, south and north, negative cut), as the app's
/// resizeTerrain makes it: world positions stay, a new corner copies the nearest corner of the old edge (its variation
/// too: the app rolls new ones, which is the same for the subterrains).
pub(crate) fn map_sized(t: &Terrain, change: [i64; 4]) -> Terrain {
    let [l, r, b, n] = change;
    let (w, h) = ((t.width as i64 + l + r) as usize, (t.height as i64 + b + n) as usize);
    let mut corners = Vec::with_capacity(w * h);
    for y in 0..h as i64 {
        for x in 0..w as i64 {
            let (ox, oy) = ((x - l).clamp(0, t.width as i64 - 1) as usize, (y - b).clamp(0, t.height as i64 - 1) as usize);
            corners.push(t.corners[oy * t.width + ox]);
        }
    }
    Terrain { width: w, height: h, offset: [t.offset[0] - (l * 128) as f32, t.offset[1] - (b * 128) as f32], corners, ..t.clone() }
}

/// `w3proj verify`'s Map Size check of a split layout's files (relative to `map/`): the terrain grown by `by` corners on
/// every side (`map_sized`, objects as they are) and cut back to its size gives the same files.
pub fn map_size_round_trip(files: &BTreeMap<String, Vec<u8>>, by: i64) -> Result<bool> {
    let layout = Layout::parse(files.get(LAYOUT_FILE).ok_or_else(|| Error::Project(format!("map/{LAYOUT_FILE} is missing")))?)?;
    let mut flat = files.clone();
    flatten(&mut flat)?;
    let t = w3e::terrain_from_text(&flat[FLAT_FILE])?;
    let flats: Flats = KINDS.into_iter().filter(|k| layout.objects.has(*k)).map(|k| (k, flat[k.flat()].clone())).collect();
    let grown = resized_files(files, &layout, &map_sized(&t, [by; 4]), &flats, Some(&layout.objects.twice))?;
    let back = resized_files(&grown, &Layout::parse(&grown[LAYOUT_FILE])?, &t, &flats, Some(&layout.objects.twice))?;
    Ok(back.into_iter().eq(files.iter().filter(|(k, _)| under_dir(k)).map(|(k, v)| (k.clone(), v.clone()))))
}

/// The split layout's files (relative to `map/`) after Map Size made the terrain `t` (another size or offset; the
/// object files `flats` as the resize left them): the subterrains follow (`resized_canvas`), every file is cut anew from
/// `t` and `flats`, the pathing overrides (read from `files` with `layout`) move with their ground, those now off the
/// map go. The whole new set of files: one of `files` under `map/terrain/` that isn't in it is no longer the layout's.
/// `kept`: as for `slice_terrain`.
pub(super) fn resized_files(
    files: &BTreeMap<String, Vec<u8>>,
    layout: &Layout,
    t: &Terrain,
    flats: &Flats,
    kept: Option<&objects::Twice>,
) -> Result<BTreeMap<String, Vec<u8>>> {
    let shift = canvas_shift(layout, t)?;
    let mut subs = resized_canvas(&layout.subterrains, layout.corners(), [t.width, t.height], shift)?;
    cover_growth(&mut subs, layout.corners(), t, shift, &layout.default_corner)?;
    let pathing = crate::terrain_pathing::assemble(layout, &|p| files.get(p).cloned())?;
    let mut sliced = slice_terrain(t, subs, layout.default_corner, layout.doo_header.clone(), flats, kept)?;
    if let Some(json) = pathing {
        let cells = crate::terrain_pathing::parse_json(&json, layout.corners())?;
        let [w, h] = crate::terrain_pathing::map_size([t.width, t.height]);
        let moved: Vec<crate::terrain_pathing::Cell> = cells
            .into_iter()
            .filter_map(|c| {
                let (x, y) = (i64::from(c.x) + shift[0] * 4, i64::from(c.y) + shift[1] * 4);
                (x >= 0 && y >= 0 && (x as usize) < w && (y as usize) < h).then_some(crate::terrain_pathing::Cell { x: x as u32, y: y as u32, ..c })
            })
            .collect();
        let new_layout = Layout::parse(&sliced[LAYOUT_FILE])?;
        sliced.extend(crate::terrain_pathing::slice(&crate::terrain_pathing::json_text([t.width, t.height], &moved), &new_layout)?);
    }
    Ok(sliced)
}

/// Beside an edge no subterrain reaches, the strip Map Size adds lies in none of the resized subterrains `subs`. Where
/// it holds a corner other than the default one (the copied ground gets new variations), it is added as a subterrain of
/// its own, so nothing is lost: rectangles over the added, uncovered corners, named after the side ("east_edge"), each
/// with the next block of creation numbers. A rectangle holding the default corner alone stays uncovered. Cutting the
/// strip off again (Undo Resize) takes its subterrain with it. `old`: the canvas before, `shift`: corners added west
/// and south.
pub(super) fn cover_growth(subs: &mut Vec<Subterrain>, old: [usize; 2], t: &Terrain, shift: [i64; 2], default_corner: &Corner) -> Result<()> {
    let (w, h) = (t.width, t.height);
    // The added corners in no subterrain.
    let added = |at: usize, d: i64, old_n: usize| (at as i64) < d || at as i64 - d >= old_n as i64;
    let mut open: Vec<bool> = (0..w * h).map(|i| added(i % w, shift[0], old[0]) || added(i / w, shift[1], old[1])).collect();
    for s in subs.iter() {
        for row in s.y..(s.y + s.h).min(h) {
            open[row * w + s.x.min(w)..row * w + (s.x + s.w).min(w)].fill(false);
        }
    }
    let mut block = next_block(subs);
    for start in 0..w * h {
        if !open[start] {
            continue;
        }
        let (x, y) = (start % w, start / w);
        let width = (x..w).take_while(|&cx| open[y * w + cx]).count();
        let height = (y..h).take_while(|&cy| open[cy * w + x..cy * w + x + width].iter().all(|&o| o)).count();
        let mut keep = false;
        for row in y..y + height {
            open[row * w + x..row * w + x + width].fill(false);
            keep |= t.corners[row * w + x..row * w + x + width].iter().any(|c| c != default_corner);
        }
        if !keep {
            continue;
        }
        let side = if ((x + width) as i64) <= shift[0] {
            "west"
        } else if x as i64 - shift[0] >= old[0] as i64 {
            "east"
        } else if ((y + height) as i64) <= shift[1] {
            "south"
        } else {
            "north"
        };
        let used = |n: &str| subs.iter().any(|s| s.name.eq_ignore_ascii_case(n) || s.folder.eq_ignore_ascii_case(n));
        let name = std::iter::once(format!("{side}_edge")).chain((2..).map(|i| format!("{side}_edge_{i}"))).find(|n| !used(n)).expect("a free name");
        let range = block_range(block, &name)?;
        block += 1;
        subs.push(Subterrain { folder: name.clone(), name, x, y, w: width, h: height, id_ranges: vec![range] });
    }
    Ok(())
}

/// The corners a terrain of another size adds on the canvas's west and south side (negative: cuts), as Map Size
/// changes it: world positions stay, so the shift is the offsets' difference in tiles. An offset that moved by part of
/// a tile is refused.
pub(super) fn canvas_shift(layout: &Layout, t: &Terrain) -> Result<[i64; 2]> {
    let mut out = [0i64; 2];
    for (i, o) in out.iter_mut().enumerate() {
        let d = (f64::from(layout.head.offset[i]) - f64::from(t.offset[i])) / 128.0;
        if !d.is_finite() || d.fract() != 0.0 {
            return Err(Error::Project(format!(
                "the terrain's offset moved by part of a tile ({} to {}), so the subterrains can't follow it (map/{LAYOUT_FILE}): merge them first (Merge Subterrains)",
                layout.head.offset[i], t.offset[i]
            )));
        }
        *o = d as i64;
    }
    Ok(out)
}

/// The subterrains of a canvas of `old` corners after Map Size made it `new`, `shift` corners added on the west and
/// south (negative: cut off), as the flat resize changes the map: each rectangle keeps its ground (moves by `shift` in
/// corners), one that reached an edge of the old canvas reaches the same edge of the new one (the ground Map Size adds
/// copies the edge, so it is the edge subterrain's), what lies past the new canvas is cut off, and a subterrain cut
/// off entirely goes (its objects went with the resize, as in a flat map). Names, folders and id ranges stay. Refused
/// when none is left.
///
/// The rule for growth, per axis: the strip added on a side joins every subterrain that reached that side, each over
/// its own span along it, so the rectangles stay rectangles and still tile the canvas; a corner region (two sides grown)
/// joins the subterrain that held that corner, as it reached both sides. A layout covering the whole canvas therefore
/// covers the new one; for a strip no subterrain reaches see `cover_growth`.
pub fn resized_canvas(subs: &[Subterrain], old: [usize; 2], new: [usize; 2], shift: [i64; 2]) -> Result<Vec<Subterrain>> {
    let span = |at: usize, len: usize, old_n: usize, new_n: usize, d: i64| -> Option<(usize, usize)> {
        let (mut a, mut b) = (at as i64 + d, (at + len) as i64 + d);
        if at == 0 && d > 0 {
            a = 0;
        }
        if at + len == old_n {
            b = b.max(new_n as i64);
        }
        let (a, b) = (a.max(0), b.min(new_n as i64));
        (b > a).then_some((a as usize, (b - a) as usize))
    };
    let out: Vec<Subterrain> = subs
        .iter()
        .filter_map(|s| {
            let (x, w) = span(s.x, s.w, old[0], new[0], shift[0])?;
            let (y, h) = span(s.y, s.h, old[1], new[1], shift[1])?;
            Some(Subterrain { x, y, w, h, ..s.clone() })
        })
        .collect();
    if out.is_empty() {
        return Err(Error::Project("the new map size leaves no subterrain (there has to be one at least)".into()));
    }
    Ok(out)
}

// ---- the Pathing tool's file of a split project (the app's file layer) ----

/// A split project's layout, for its pathing files.
pub(super) fn pathing_layout(project: &Path) -> Result<(std::path::PathBuf, Layout)> {
    let map_dir = project.join(crate::project::MAP_DIR);
    let bytes = fs::read(map_dir.join(DIR).join("terrain.json")).map_err(|e| Error::Project(format!("map/{LAYOUT_FILE} can't be read: {e}")))?;
    Ok((map_dir, Layout::parse(&bytes)?))
}

/// A `.w3proj/pathing.json` on disk in a split project: the overrides are in the subterrains, so it is in the way.
pub(super) fn pathing_json_in_the_way(project: &Path) -> Result<()> {
    let p = crate::terrain_pathing::json_path(project);
    if p.try_exists().map_err(|e| Error::Project(format!("{} can't be checked: {e}", p.display())))? {
        return Err(Error::Project(format!(
            "{} is there, but the terrain is split and its pathing overrides are in map/{DIR}/<subterrain>/{}: move {} away (its overrides aren't read)",
            crate::terrain_pathing::JSON_NAME,
            crate::terrain_pathing::FILE,
            crate::terrain_pathing::JSON_NAME
        )));
    }
    Ok(())
}

/// The subterrains' `pathing.txt` that are there (relative to `map/`), of a split project.
pub fn pathing_files(project: &Path) -> Result<Vec<String>> {
    let (map_dir, layout) = pathing_layout(project)?;
    if let Some(p) = crate::terrain_open::of_map_dir(&map_dir, &layout)? {
        return crate::terrain_open::pathing_files(&map_dir, &layout, &p);
    }
    let mut out = Vec::new();
    for p in layout.subterrains.iter().map(crate::terrain_pathing::path) {
        let at = crate::paths::join_rel(&map_dir, &p);
        if at.try_exists().map_err(|e| Error::Project(format!("map/{p} can't be checked: {e}")))? {
            out.push(p);
        }
    }
    Ok(out)
}

/// A split project's `.w3proj/pathing.json` as the Pathing tool reads it, assembled from the subterrains' `pathing.txt`
/// (`crate::terrain_pathing::assemble`): None when no subterrain has one. A damaged one is an error naming its line, never
/// fewer overrides; so is a real `.w3proj/pathing.json` beside them.
pub fn read_pathing(project: &Path) -> Result<Option<Vec<u8>>> {
    let (map_dir, layout) = pathing_layout(project)?;
    pathing_json_in_the_way(project)?;
    if let Some(p) = crate::terrain_open::of_map_dir(&map_dir, &layout)? {
        return crate::terrain_open::read_pathing(&map_dir, &layout, &p);
    }
    let mut files = BTreeMap::new();
    let paths: Vec<String> = layout.subterrains.iter().map(crate::terrain_pathing::path).collect();
    read_if_there(&map_dir, &paths.iter().map(String::as_str).collect::<Vec<_>>(), &mut files)?;
    crate::terrain_pathing::assemble(&layout, &|p| files.get(p).cloned())
}

/// Writes a split project's `.w3proj/pathing.json` into the subterrains' `pathing.txt` (`crate::terrain_pathing::slice`):
/// only files whose bytes change are written, a subterrain left without overrides loses its file. The paths written and
/// removed (relative to `map/`). Nothing is written when the content can't be kept there.
pub fn write_pathing(project: &Path, bytes: &[u8]) -> Result<(Vec<String>, Vec<String>)> {
    let _one = FLAT_WRITES.lock().unwrap_or_else(|e| e.into_inner());
    let (map_dir, layout) = pathing_layout(project)?;
    pathing_json_in_the_way(project)?;
    // Some subterrains closed: the open ones' files only, and only when nothing outside them changed.
    let (sliced, removable) = match crate::terrain_open::of_map_dir(&map_dir, &layout)? {
        Some(p) => crate::terrain_open::write_pathing(&map_dir, &layout, &p, bytes)?,
        None => {
            let sliced = crate::terrain_pathing::slice(bytes, &layout)?;
            let removable = layout.subterrains.iter().map(crate::terrain_pathing::path).filter(|p| !sliced.contains_key(p)).collect();
            (sliced, removable)
        }
    };
    let written = write_changed(&map_dir, &sliced)?;
    let mut removed = Vec::new();
    for p in removable {
        match fs::remove_file(crate::paths::join_rel(&map_dir, &p)) {
            Ok(()) => removed.push(p),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(Error::Project(format!("map/{p} can't be removed: {e}"))),
        }
    }
    Ok((written, removed))
}

/// A project split before derived files and pathing overrides moved out of `map/` and `.w3proj/pathing.json` (stage 1):
/// its derived files go into the store (`crate::derived::migrate`), its `.w3proj/pathing.json` into the subterrains'
/// `pathing.txt` when none has one yet (kept as `build/pathing.json.bak`). Nothing for a flat project. What moved,
/// relative to the project. A pathing.json that can't go into the subterrains is an error (it stays where it is).
pub fn migrate_split(project: &Path) -> Result<Vec<String>> {
    if !is_split_on_disk(&project.join(crate::project::MAP_DIR))? {
        return Ok(Vec::new());
    }
    let mut moved: Vec<String> = crate::derived::migrate(project)?.into_iter().map(|n| format!("{}/{n}", crate::project::MAP_DIR)).collect();
    if let Some(json) = crate::terrain_pathing::read_json(project)? {
        if pathing_files(project)?.is_empty() {
            // The same overrides in other files: derived files that followed them still do.
            let fresh = derived_fresh(project)?;
            let _one = FLAT_WRITES.lock().unwrap_or_else(|e| e.into_inner());
            let (map_dir, layout) = pathing_layout(project)?;
            let sliced = crate::terrain_pathing::slice(&json, &layout)?;
            let backup = crate::terrain_pathing::backup_path(project)?;
            write_changed(&map_dir, &sliced)?;
            move_to_backup(project, &backup)?;
            moved.push(crate::terrain_pathing::JSON_NAME.to_string());
            if fresh {
                crate::derived::record_now(project)?;
            }
        }
    }
    Ok(moved)
}

/// Deletes a split project's `.w3proj/pathing.json`: every subterrain's `pathing.txt`. The paths removed (relative to `map/`).
pub fn delete_pathing(project: &Path) -> Result<Vec<String>> {
    let _one = FLAT_WRITES.lock().unwrap_or_else(|e| e.into_inner());
    let (map_dir, layout) = pathing_layout(project)?;
    // Some subterrains closed: only the open ones' files go (a closed one's, halo or not, is never touched).
    let partial = crate::terrain_open::of_map_dir(&map_dir, &layout)?;
    let open: HashSet<String> = layout.subterrains.iter().enumerate().filter(|(i, _)| partial.as_ref().is_none_or(|p| p.open[*i])).map(|(_, s)| crate::terrain_pathing::path(s)).collect();
    let mut removed = Vec::new();
    for p in pathing_files(project)?.into_iter().filter(|p| open.contains(p)) {
        fs::remove_file(crate::paths::join_rel(&map_dir, &p))?;
        removed.push(p);
    }
    Ok(removed)
}

