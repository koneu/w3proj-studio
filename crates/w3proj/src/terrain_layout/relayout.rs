//! New, resized, renamed and joined subterrains; the layout editor's preview and undo.

use super::*;

// ---- new, resized, renamed and joined subterrains ----

/// One subterrain of a new layout (`relayout`): its name and rectangle, and the subterrains of the current layout it
/// continues (`from`): one for a subterrain kept, moved, resized or renamed, several for subterrains joined into one,
/// none for a new one. `from` None: the subterrain of the same name if there is one, else none.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Planned {
    pub rect: Rect,
    pub from: Option<Vec<String>>,
}

/// `NAME:x,y,w,h` (the subterrain of that name, or a new one) or `NAME=OLD[+OLD…]:x,y,w,h` (what it continues: a
/// rename, or several joined; `NAME=:x,y,w,h` a new one even where the name was there).
impl std::str::FromStr for Planned {
    type Err = String;
    fn from_str(s: &str) -> std::result::Result<Planned, String> {
        let (head, nums) = s.rsplit_once(':').ok_or_else(|| format!("\"{s}\" isn't NAME[=OLD+OLD]:x,y,w,h"))?;
        let (name, from) = match head.split_once('=') {
            Some((n, f)) => (n, Some(f.split('+').map(str::trim).filter(|x| !x.is_empty()).map(str::to_string).collect())),
            None => (head, None),
        };
        let rect: Rect = format!("{name}:{nums}").parse()?;
        Ok(Planned { rect, from })
    }
}

/// The first block of 10000 creation numbers above every range of `subs` (1 at least).
pub(super) fn next_block(subs: &[Subterrain]) -> u64 {
    subs.iter().flat_map(|s| s.id_ranges.iter()).map(|r| u64::from(r[1]) / 10000 + 1).max().unwrap_or(1)
}

/// Block `block`'s id range, for the new subterrain `name`.
pub(super) fn block_range(block: u64, name: &str) -> Result<[u32; 2]> {
    let none = || Error::Project(format!("no id range is left above the others for \"{name}\""));
    let lo = u32::try_from(block * 10000).map_err(|_| none())?;
    Ok([lo, lo.checked_add(9999).ok_or_else(none)?])
}

/// The split project files (relative to `map/`) cut into a new set of subterrains (`plan`): the whole terrain, the
/// placed objects and regions and the pathing overrides are read from the current layout and sliced into the new one,
/// so nothing changes but which file holds what. Objects go where their position lies (`terrain_objects`, as a split).
/// A subterrain keeps the id ranges of those it continues (joined ones: all of theirs) and its folder when it keeps
/// its name; a new one gets the next block of 10000 above every range. `terrain.json`'s canvas, palettes, default
/// corner and object headers stay. Refused, `files` unchanged, when the new layout isn't one (overlaps, past the canvas,
/// names or folders twice), a corner it leaves uncovered differs from the default corner, a pathing override would lie
/// in no subterrain, an old subterrain is continued twice or isn't there, or a folder would only change its case.
pub fn relayout(files: &mut BTreeMap<String, Vec<u8>>, plan: &[Planned]) -> Result<()> {
    if !is_split(files)? {
        return Err(Error::Project(format!("the terrain isn't split (there is no map/{LAYOUT_FILE})")));
    }
    if plan.is_empty() {
        return Err(Error::Project("there has to be one subterrain at least".into()));
    }
    let old = Layout::parse(&files[LAYOUT_FILE])?;
    let mut block = next_block(&old.subterrains);
    let mut taken: HashMap<&str, &str> = HashMap::new();
    let mut subs = Vec::with_capacity(plan.len());
    for p in plan {
        let name = p.rect.name.as_str();
        let from: Vec<&str> = match &p.from {
            Some(f) => f.iter().map(String::as_str).collect(),
            None => old.subterrains.iter().filter(|s| s.name == name).map(|s| s.name.as_str()).collect(),
        };
        let mut ranges = Vec::new();
        let mut folder = name.to_string();
        for f in &from {
            let o = old.subterrains.iter().find(|s| s.name == *f).ok_or_else(|| Error::Project(format!("there is no subterrain \"{f}\" to make \"{name}\" from")))?;
            if let Some(other) = taken.insert(o.name.as_str(), name) {
                return Err(Error::Project(format!("subterrain \"{f}\" can't go into both \"{other}\" and \"{name}\"")));
            }
            ranges.extend(o.id_ranges.iter().copied());
            if o.name == name {
                folder = o.folder.clone();
            }
        }
        if let Some(o) = old.subterrains.iter().find(|o| o.folder != folder && o.folder.eq_ignore_ascii_case(&folder)) {
            return Err(Error::Project(format!(
                "folder \"{}\" can't become \"{folder}\": only the case changes, and Windows and macOS see one folder (rename it to another name first)",
                o.folder
            )));
        }
        if ranges.is_empty() {
            ranges.push(block_range(block, name)?);
            block += 1;
        }
        ranges.sort();
        subs.push(Subterrain { name: name.to_string(), folder, x: p.rect.x, y: p.rect.y, w: p.rect.w, h: p.rect.h, id_ranges: ranges });
    }
    // The flat form (what the map is), then sliced into the new rectangles; nothing of it is kept if that refuses.
    let mut flat = files.clone();
    flatten(&mut flat)?;
    let pathing = crate::terrain_pathing::assemble(&old, &|p| files.get(p).cloned())?;
    let t = w3e::terrain_from_text(&flat[FLAT_FILE])?;
    let (mut flats, _) = flat_object_files(&flat)?;
    // A flat object file beside the layout (a kind the subterrains don't hold) stays where it is: the next write of
    // that kind moves it in (`adopt_kind`). Sliced in here it would be on disk twice, and an undo would lose it.
    flats.retain(|k, _| old.objects.has(*k));
    let mut new = slice_terrain(&t, subs, old.default_corner, old.doo_header.clone(), &flats, Some(&old.objects.twice))?;
    if let Some(json) = pathing {
        let layout = Layout::parse(&new[LAYOUT_FILE])?;
        new.extend(crate::terrain_pathing::slice(&json, &layout).map_err(|e| Error::Project(format!("the pathing overrides don't fit the new subterrains: {e}")))?);
    }
    files.retain(|k, _| !under_dir(k));
    files.extend(new);
    Ok(())
}

/// `relayout` of a split project on disk: the new layout's files written (only those whose bytes changed), then the
/// old files it doesn't have removed (a renamed subterrain's folder goes). Nothing is written when it refuses. The
/// local choice of open subterrains (`build/open-subterrains.json`) follows: a subterrain is open when one it
/// continues was, or when it is new. The derived files' record is made again when it said they followed (the map is
/// the same).
pub fn relayout_project(project: &Path, plan: &[Planned]) -> Result<Converted> {
    let _one = FLAT_WRITES.lock().unwrap_or_else(|e| e.into_inner());
    relayout_on_disk(project, plan)
}

/// `relayout_project` without taking `FLAT_WRITES` (the caller holds it).
pub(super) fn relayout_on_disk(project: &Path, plan: &[Planned]) -> Result<Converted> {
    let map_dir = project.join(crate::project::MAP_DIR);
    if !is_split_on_disk(&map_dir)? {
        return Err(Error::Project(format!("the terrain isn't split (there is no map/{LAYOUT_FILE})")));
    }
    let mut files = read_layout_files(&map_dir)?;
    // Flat object files beside the layout: flatten refuses a kind in both.
    let flat_names: Vec<&str> = KINDS.iter().flat_map(|k| [k.flat(), k.raw()]).collect();
    read_if_there(&map_dir, &flat_names, &mut files)?;
    let before: Vec<String> = files.keys().filter(|k| under_dir(k)).cloned().collect();
    let fresh = derived_fresh(project)?;
    let opened = match fs::read(crate::terrain_open::path(project)) {
        Ok(b) => Some(crate::terrain_open::parse(&b)?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(Error::Project(format!("{} can't be read: {e}", crate::terrain_open::NAME))),
    };
    let old = Layout::parse(&files[LAYOUT_FILE])?;
    relayout(&mut files, plan)?;
    let new = Layout::parse(&files[LAYOUT_FILE])?;
    let open_now: Option<Vec<String>> = opened.map(|was| {
        plan.iter()
            .filter(|p| {
                let from: Vec<&str> = match &p.from {
                    Some(f) => f.iter().map(String::as_str).collect(),
                    None => old.subterrains.iter().filter(|s| s.name == p.rect.name).map(|s| s.name.as_str()).collect(),
                };
                from.is_empty() || from.iter().any(|f| was.iter().any(|w| w == f))
            })
            .map(|p| p.rect.name.clone())
            .collect()
    });
    let layout_files: BTreeMap<String, Vec<u8>> = files.into_iter().filter(|(k, _)| under_dir(k)).collect();
    let written = write_changed(&map_dir, &layout_files)?;
    let removed = FOLDER.remove_stale(&map_dir, &before, &layout_files)?;
    for s in &old.subterrains {
        if !new.subterrains.iter().any(|n| n.folder == s.folder) {
            FOLDER.remove_empty(&map_dir, Some(&s.folder));
        }
    }
    if let Some(names) = open_now {
        let all = new.subterrains.iter().map(|s| s.name.clone()).collect::<Vec<_>>();
        crate::terrain_open::store(project, &new, if names.is_empty() { &all } else { &names })?;
    }
    if fresh {
        crate::derived::record_now(project)?;
    }
    let at = |p: &String| format!("{}/{p}", crate::project::MAP_DIR);
    Ok(Converted { written: written.iter().map(at).collect(), removed: removed.into_iter().map(at).collect(), ..Default::default() })
}

// ---- the layout editor: what a change would do, and taking one back ----

/// One subterrain of a layout as the layout editor previews it (`relayout_preview`, `split_preview`).
#[derive(Debug, serde::Serialize)]
pub struct PreviewSub {
    pub name: String,
    pub folder: String,
    pub x: usize,
    pub y: usize,
    pub w: usize,
    pub h: usize,
    #[serde(rename = "idRanges")]
    pub id_ranges: Vec<[u32; 2]>,
    /// The subterrains of the current layout it continues (none: a new one, or a split).
    pub from: Vec<String>,
    pub doodads: usize,
    pub units: usize,
    pub regions: usize,
}

/// Objects of one kind that change subterrain: they were in `from`, which the subterrain `to` doesn't continue.
#[derive(Debug, PartialEq, Eq, serde::Serialize)]
pub struct Move {
    pub kind: &'static str,
    pub from: String,
    pub to: String,
    pub count: usize,
}

/// What a change of the subterrains would do, nothing written: the files written and removed (relative to the
/// project), every subterrain afterwards with its objects, and the objects that change subterrain.
#[derive(Debug, Default, serde::Serialize)]
pub struct Preview {
    pub written: Vec<String>,
    pub removed: Vec<String>,
    pub subterrains: Vec<PreviewSub>,
    pub moves: Vec<Move>,
}

/// The entries of a subterrain's object file of `kind`, every list (doodads: the special ones too), each as one
/// canonical text without `order` (a place in the flat file, not part of the object). No file: none.
pub(super) fn sub_objects(files: &BTreeMap<String, Vec<u8>>, s: &Subterrain, kind: Kind) -> Result<Vec<String>> {
    let path = s.object_path(kind);
    let Some(bytes) = files.get(&path) else { return Ok(Vec::new()) };
    let doc: Value = serde_json::from_slice(bytes).map_err(|e| bad(format!("map/{path} isn't JSON: {e}")))?;
    let mut out = Vec::new();
    for key in [kind.name(), "specials"] {
        for e in doc.get(key).and_then(Value::as_array).into_iter().flatten() {
            let mut e = e.clone();
            if let Some(m) = e.as_object_mut() {
                m.shift_remove("order");
            }
            out.push(e.to_string());
        }
    }
    Ok(out)
}

/// What the files `new` make of the files `old` (both relative to `map/`; `old` split or flat): per subterrain of
/// `new` its objects, the objects of each kind that come from a subterrain it doesn't continue (`from`: a new name →
/// the old names it continues), the files written and removed.
pub(super) fn preview_of(old: &BTreeMap<String, Vec<u8>>, new: &BTreeMap<String, Vec<u8>>, from: &HashMap<String, Vec<String>>) -> Result<Preview> {
    let layout = Layout::parse(&new[LAYOUT_FILE])?;
    // Where each object was: its text → the old subterrains holding such an object.
    let mut was: HashMap<(Kind, String), Vec<String>> = HashMap::new();
    if is_split(old)? {
        for s in &Layout::parse(&old[LAYOUT_FILE])?.subterrains {
            for kind in KINDS {
                for o in sub_objects(old, s, kind)? {
                    was.entry((kind, o)).or_default().push(s.name.clone());
                }
            }
        }
    }
    let mut moves: BTreeMap<(Kind, String, String), usize> = BTreeMap::new();
    let mut subterrains = Vec::with_capacity(layout.subterrains.len());
    for s in &layout.subterrains {
        let continues = from.get(&s.name).cloned().unwrap_or_default();
        let mut counts = [0usize; 3];
        for (k, kind) in KINDS.iter().enumerate() {
            let list = sub_objects(new, s, *kind)?;
            counts[k] = list.len();
            for o in list {
                if let Some(old_name) = was.get_mut(&(*kind, o)).and_then(Vec::pop) {
                    if !continues.contains(&old_name) {
                        *moves.entry((*kind, old_name, s.name.clone())).or_default() += 1;
                    }
                }
            }
        }
        subterrains.push(PreviewSub {
            name: s.name.clone(),
            folder: s.folder.clone(),
            x: s.x,
            y: s.y,
            w: s.w,
            h: s.h,
            id_ranges: s.id_ranges.clone(),
            from: continues,
            doodads: counts[0],
            units: counts[1],
            regions: counts[2],
        });
    }
    let at = |p: &String| format!("{}/{p}", crate::project::MAP_DIR);
    Ok(Preview {
        written: new.iter().filter(|(k, b)| old.get(*k) != Some(*b)).map(|(k, _)| at(k)).collect(),
        removed: old.keys().filter(|k| !new.contains_key(*k)).map(at).collect(),
        subterrains,
        moves: moves.into_iter().map(|((kind, from, to), count)| Move { kind: kind.name(), from, to, count }).collect(),
    })
}

/// What `relayout_project` would do with `plan`, nothing written; its refusals as the error.
pub fn relayout_preview(project: &Path, plan: &[Planned]) -> Result<Preview> {
    let map_dir = project.join(crate::project::MAP_DIR);
    let old = {
        let _one = FLAT_WRITES.lock().unwrap_or_else(|e| e.into_inner());
        if !is_split_on_disk(&map_dir)? {
            return Err(Error::Project(format!("the terrain isn't split (there is no map/{LAYOUT_FILE})")));
        }
        let mut files = read_layout_files(&map_dir)?;
        let flat_names: Vec<&str> = KINDS.iter().flat_map(|k| [k.flat(), k.raw()]).collect();
        read_if_there(&map_dir, &flat_names, &mut files)?;
        files
    };
    let layout = Layout::parse(&old[LAYOUT_FILE])?;
    let mut new = old.clone();
    relayout(&mut new, plan)?;
    let from = plan
        .iter()
        .map(|p| {
            let continues = match &p.from {
                Some(f) => f.clone(),
                None => layout.subterrains.iter().filter(|s| s.name == p.rect.name).map(|s| s.name.clone()).collect(),
            };
            (p.rect.name.clone(), continues)
        })
        .collect();
    preview_of(&old, &new, &from)
}

/// What `split_project` would do with `rects`, nothing written; its refusals as the error.
pub fn split_preview(project: &Path, rects: &[Rect]) -> Result<Preview> {
    let plan = {
        let _one = FLAT_WRITES.lock().unwrap_or_else(|e| e.into_inner());
        split_plan(project, rects)?
    };
    preview_of(&plan.old, &plan.files, &HashMap::new())
}

/// A split project's layout as it is on disk: the files under `map/terrain/` (relative to `map/`) and the open choice
/// (`build/open-subterrains.json`, None when there is none). What `restore_layout` puts back.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LayoutState {
    pub files: BTreeMap<String, Vec<u8>>,
    pub open: Option<Vec<u8>>,
}

impl LayoutState {
    /// How many bytes it holds.
    pub fn size(&self) -> usize {
        self.files.values().map(Vec::len).sum::<usize>() + self.open.as_ref().map_or(0, Vec::len)
    }
}

pub(super) fn layout_state(project: &Path) -> Result<LayoutState> {
    let files = read_layout_files(&project.join(crate::project::MAP_DIR))?;
    let open = match fs::read(crate::terrain_open::path(project)) {
        Ok(b) => Some(b),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(Error::Project(format!("{} can't be read: {e}", crate::terrain_open::NAME))),
    };
    Ok(LayoutState { files, open })
}

/// `relayout_project`, with the layout as it was before and as it is after: what taking it back needs
/// (`restore_layout`).
pub fn relayout_project_undoable(project: &Path, plan: &[Planned]) -> Result<(Converted, LayoutState, LayoutState)> {
    let _one = FLAT_WRITES.lock().unwrap_or_else(|e| e.into_inner());
    if !is_split_on_disk(&project.join(crate::project::MAP_DIR))? {
        return Err(Error::Project(format!("the terrain isn't split (there is no map/{LAYOUT_FILE})")));
    }
    let before = layout_state(project)?;
    let done = relayout_on_disk(project, plan)?;
    let after = layout_state(project)?;
    Ok((done, before, after))
}

/// Puts a split project's layout (the files under `map/terrain/` and the open choice) back to `to`, only while it is
/// `from` on disk: anything saved since (an edit in a subterrain, another change of the layout) refuses it, so nothing
/// is lost. Files whose bytes differ are written, the others removed, folders left empty go; the derived files'
/// record is made again when it said they followed (the map is the same).
pub fn restore_layout(project: &Path, from: &LayoutState, to: &LayoutState) -> Result<Converted> {
    let _one = FLAT_WRITES.lock().unwrap_or_else(|e| e.into_inner());
    let map_dir = project.join(crate::project::MAP_DIR);
    let now = layout_state(project)?;
    if now != *from {
        let mut changed: Vec<String> = now.files.keys().chain(from.files.keys()).filter(|k| now.files.get(*k) != from.files.get(*k)).map(|k| format!("map/{k}")).collect();
        changed.sort();
        changed.dedup();
        if now.open != from.open {
            changed.push(crate::terrain_open::NAME.to_string());
        }
        let shown = changed.iter().take(3).cloned().collect::<Vec<_>>().join(", ");
        let more = if changed.len() > 3 { format!(" and {} more", changed.len() - 3) } else { String::new() };
        return Err(Error::Project(format!("the subterrains' files changed since ({shown}{more}): taking the change back would lose that")));
    }
    let fresh = derived_fresh(project)?;
    let written = write_changed(&map_dir, &to.files)?;
    let removed = FOLDER.remove_stale(&map_dir, now.files.keys(), &to.files)?;
    let prefix = format!("{DIR}/");
    let folders: HashSet<&str> = removed.iter().filter_map(|p| p.strip_prefix(&prefix)).filter_map(|p| p.split_once('/')).map(|(f, _)| f).collect();
    for f in folders {
        FOLDER.remove_empty(&map_dir, Some(f));
    }
    let at = |p: &String| format!("{}/{p}", crate::project::MAP_DIR);
    let mut done = Converted { written: written.iter().map(at).collect(), removed: removed.into_iter().map(at).collect(), ..Default::default() };
    if now.open != to.open {
        let p = crate::terrain_open::path(project);
        match &to.open {
            Some(b) => {
                crate::project::write_atomic(&p, b)?;
                done.written.push(crate::terrain_open::NAME.to_string());
            }
            None => {
                fs::remove_file(&p).map_err(|e| Error::Project(format!("{} can't be removed: {e}", crate::terrain_open::NAME)))?;
                done.removed.push(crate::terrain_open::NAME.to_string());
            }
        }
    }
    if fresh {
        crate::derived::record_now(project)?;
    }
    Ok(done)
}

