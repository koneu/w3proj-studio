//! The merge driver's side file, `build/merge-conflicts.json` in the project (git-ignored with `build/`): per file the
//! driver left with open conflicts, the three versions it merged, the choices made so far and the numbers it gave, so
//! a conflict can be settled as ours or theirs later by merging again (`settle`); and the entries it renumbered whose
//! references are still to follow (`backend::mergedriver`). A file with nothing open left goes from it, and the side
//! file goes with its last file.
//!
//! A side file that is there but can't be read is an error, never taken for none: the driver then leaves the file to
//! git's text merge rather than write over what it records.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::{merge, split_map_path, Choice, Conflict, Merged, Numbers, RefKind, Renumbered};
use crate::{Error, Result};

/// Where the side file is, from the project's root.
pub const SIDE_FILE: &str = "build/merge-conflicts.json";
const FORMAT: &str = "w3proj.mergeConflicts/1";

/// The side file.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct SideFile {
    pub format: String,
    /// By the file's path from the project's root.
    pub files: BTreeMap<String, FileRecord>,
}

/// One file the driver left with something open.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileRecord {
    pub base: String,
    pub ours: String,
    pub theirs: String,
    /// The conflicts settled so far.
    #[serde(default)]
    pub choices: BTreeMap<String, Choice>,
    /// The numbers the driver gave renumbered entries (by entry id): a merge again gives the same.
    #[serde(default)]
    pub assigned: BTreeMap<String, u64>,
    /// The conflicts still open.
    #[serde(default)]
    pub conflicts: Vec<Conflict>,
    /// The renumbered entries whose references are still to follow.
    #[serde(default)]
    pub renumbered: Vec<Renumbered>,
    /// The merge it comes from (a record of an earlier version: not known).
    #[serde(flatten)]
    pub origin: Origin,
}

/// The merge a record comes from, as far as the driver can tell while git runs it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Origin {
    /// The commit HEAD was at.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head: Option<String>,
    /// The commit `git merge` (or pull) merges in; not known for a cherry-pick, a rebase or a stash.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub incoming: Option<String>,
}

impl Origin {
    /// Whether `other` is surely another merge begun on the same commit (this one was given up then).
    fn replaced_by(&self, other: &Origin) -> bool {
        self.head.is_some() && self.head == other.head && self.incoming.is_some() && other.incoming.is_some() && self.incoming != other.incoming
    }
}

impl FileRecord {
    fn open(&self) -> bool {
        !self.conflicts.is_empty() || !self.renumbered.is_empty()
    }
}

fn bad(m: impl Into<String>) -> Error {
    Error::Project(m.into())
}

/// The project's side file: None when there is none; an error when it can't be read.
pub fn read(project: &Path) -> Result<Option<SideFile>> {
    let path = crate::paths::join_rel(project, SIDE_FILE);
    let bytes = match std::fs::read(&path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(bad(format!("{SIDE_FILE} can't be read: {e}"))),
    };
    let side: SideFile = serde_json::from_slice(&bytes).map_err(|e| bad(format!("{SIDE_FILE} can't be read: {e}")))?;
    if side.format != FORMAT {
        return Err(bad(format!("{SIDE_FILE} is in format {:?}, not {FORMAT}: update W3Proj Studio", side.format)));
    }
    Ok(Some(side))
}

/// Writes the side file in one step; one without files is removed. Whether it is there afterwards.
pub fn write(project: &Path, side: &SideFile) -> Result<bool> {
    let path = crate::paths::join_rel(project, SIDE_FILE);
    if side.files.is_empty() {
        match std::fs::remove_file(&path) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(bad(format!("{SIDE_FILE} can't be removed: {e}"))),
        }
        return Ok(false);
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut bytes = serde_json::to_vec_pretty(side).expect("JSON serializes");
    bytes.push(b'\n');
    crate::atomic::write(&path, &bytes)?;
    Ok(true)
}

/// The project a folder belongs to: the nearest folder from it upwards with a `w3proj.toml`, else the folder itself;
/// a campaign's chapter map (`<campaign>/maps/<chapter>/`, a project of its own) belongs to its campaign, whose side
/// file names the chapter in each file's path (`maps/<chapter>/map/…`).
pub fn project_root(start: &Path) -> PathBuf {
    let Some(found) = start.ancestors().find(|d| d.join(crate::project::MANIFEST).is_file()) else { return start.to_path_buf() };
    match found.parent().filter(|p| p.file_name().is_some_and(|n| n == crate::project::MAPS_DIR)).and_then(Path::parent) {
        Some(campaign) if campaign.join(crate::project::MANIFEST).is_file() => campaign.to_path_buf(),
        _ => found.to_path_buf(),
    }
}

/// The chapter folder a file of the project (from its root) is in: `maps/<chapter>/…` gives `<chapter>`; None for the
/// project's own files (a map's, a campaign's own).
pub fn chapter_of(file: &str) -> Option<&str> {
    let mut parts = file.split('/');
    (parts.next() == Some(crate::project::MAPS_DIR)).then(|| parts.next()).flatten().filter(|c| !c.is_empty() && file.len() > crate::project::MAPS_DIR.len() + c.len() + 2)
}

/// A file's record merged again with `choices` (the numbers it gave before: never new ones).
pub fn merge_record(file: &str, rec: &FileRecord, choices: &BTreeMap<String, Choice>) -> Option<Merged> {
    let mut none = |_: RefKind, _: &BTreeSet<u64>| None;
    let mut numbers = Numbers { assigned: &rec.assigned, alloc: &mut none };
    merge(file, rec.base.as_bytes(), rec.ours.as_bytes(), rec.theirs.as_bytes(), choices, &mut numbers)
}

/// What the driver did with one file (`drive`).
#[derive(Debug)]
pub struct Driven {
    /// The merged file, for `%A`.
    pub bytes: Vec<u8>,
    /// The project's root and the file's path from it.
    pub project: PathBuf,
    pub file: String,
    pub conflicts: usize,
    pub renumbered: Vec<Renumbered>,
}

/// The merge driver on one file: `top` the folder git runs it in (the repository's top), `path` git's `%P` (from
/// there), and the three versions. Records what is left open in the project's side file (or takes a former record of
/// the file out of it). None when the file is git's text merge's: a file the driver doesn't merge, a side it can't
/// read, a side file it can't read. `origin`: the merge git runs it for; records of another merge begun on the same
/// commit go.
pub fn drive(top: &Path, path: &str, base: &[u8], ours: &[u8], theirs: &[u8], origin: &Origin) -> Result<Option<Driven>> {
    let Some((head, rel, kind)) = split_map_path(path) else { return Ok(None) };
    let folder = crate::paths::join_rel(top, &head);
    let project = project_root(&folder);
    // The file's path from the project's root.
    let in_project = folder.strip_prefix(&project).map(|p| p.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect::<Vec<_>>()).unwrap_or_default();
    let file = in_project.into_iter().chain([crate::project::MAP_DIR.to_string()]).chain(rel.split('/').map(str::to_string)).collect::<Vec<_>>().join("/");
    let mut side = read(&project)?.unwrap_or_else(|| SideFile { format: FORMAT.into(), files: BTreeMap::new() });
    let map_dir = folder.join(crate::project::MAP_DIR);
    let mut alloc = |k: RefKind, used: &BTreeSet<u64>| -> Option<u64> { free_number(&map_dir, &rel, kind, k, used) };
    let assigned = BTreeMap::new();
    let mut numbers = Numbers { assigned: &assigned, alloc: &mut alloc };
    let Some(merged) = merge(&rel, base, ours, theirs, &BTreeMap::new(), &mut numbers) else { return Ok(None) };
    let text = |b: &[u8]| String::from_utf8(b.to_vec()).ok();
    let open = !merged.conflicts.is_empty() || !merged.renumbered.is_empty();
    let before = side.files.len();
    side.files.retain(|_, r| !r.origin.replaced_by(origin));
    let dropped = side.files.len() != before;
    if open {
        let (Some(b), Some(o), Some(t)) = (text(base), text(ours), text(theirs)) else { return Ok(None) };
        let rec = FileRecord {
            base: b,
            ours: o,
            theirs: t,
            choices: BTreeMap::new(),
            assigned: merged.renumbered.iter().map(|r| (r.id.clone(), r.to)).collect(),
            conflicts: merged.conflicts.clone(),
            renumbered: merged.renumbered.clone(),
            origin: origin.clone(),
        };
        side.files.insert(file.clone(), rec);
        write(&project, &side)?;
    } else if side.files.remove(&file).is_some() || dropped {
        write(&project, &side)?;
    }
    Ok(Some(Driven { bytes: merged.bytes, project, file, conflicts: merged.conflicts.len(), renumbered: merged.renumbered }))
}

/// A free number for an entry renumbered in a file (`rel` below `map_dir`, the working tree's, which holds the current
/// branch's files while git merges): a placed object's the lowest free one of its subterrain's id ranges that no
/// object of its kind uses in any subterrain (nor `used`); a string's one above every number in use (and every one
/// the strings dropped at pack are kept under, which may come back). None when there is none.
fn free_number(map_dir: &Path, rel: &str, kind: super::FileKind, k: RefKind, used: &BTreeSet<u64>) -> Option<u64> {
    let mut used = used.clone();
    if k == RefKind::String {
        if let Ok(b) = std::fs::read(crate::paths::join_rel(map_dir, rel)) {
            if let Some((_, pieces)) = std::str::from_utf8(&b).ok().and_then(crate::wts::pieces) {
                used.extend(pieces.iter().map(|(n, _)| *n));
            }
        }
        let record = map_dir.parent().map(|p| crate::paths::join_rel(p, crate::wts::PRUNED_STRINGS_FILE));
        if let Some(text) = record.and_then(|r| std::fs::read_to_string(r).ok()) {
            let Ok(rec) = crate::wts::parse_pruned_record(&text) else { return None };
            used.extend(rec.keys().map(|n| n.value() as u64));
        }
        return used.iter().max().map_or(Some(1), |m| m.checked_add(1));
    }
    let super::FileKind::Placed(pk) = kind else { return None };
    let layout = crate::terrain_layout::Layout::parse_unchecked(&std::fs::read(crate::paths::join_rel(map_dir, crate::terrain_layout::LAYOUT_FILE)).ok()?).ok()?;
    let folder = rel.split('/').nth(1)?;
    let sub = layout.subterrains.iter().find(|s| s.folder == folder)?;
    for s in &layout.subterrains {
        let Ok(bytes) = std::fs::read(crate::paths::join_rel(map_dir, &s.object_path(pk))) else { continue };
        // A file that can't be read: its numbers aren't known, so none is given.
        used.extend(super::placed_numbers(pk, &bytes)?);
    }
    let free = |n: &u32| *n != 0 && *n != u32::MAX && !used.contains(&(*n as u64));
    sub.id_ranges.iter().find_map(|r| (r[0]..=r[1]).find(free)).map(u64::from)
}

/// One open entry of the side file, as Studio lists it.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    /// The file, from the project's root.
    pub file: String,
    /// The campaign's chapter the file is in (its folder under `maps/`); none for the project's own files.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chapter: Option<String>,
    /// "conflict" (settled as ours or theirs) or "renumbered" (its references follow, `backend::mergedriver`).
    pub kind: &'static str,
    pub id: String,
    pub label: String,
    pub reason: String,
    pub ours: String,
    pub theirs: String,
}

/// The project's open entries (none without a side file).
pub fn entries(project: &Path) -> Result<Vec<Entry>> {
    let Some(side) = read(project)? else { return Ok(Vec::new()) };
    let mut out = Vec::new();
    for (file, rec) in &side.files {
        let chapter = chapter_of(file).map(str::to_string);
        for c in &rec.conflicts {
            out.push(Entry { file: file.clone(), chapter: chapter.clone(), kind: "conflict", id: c.id.clone(), label: c.label.clone(), reason: c.reason.clone(), ours: c.ours.clone(), theirs: c.theirs.clone() });
        }
        for r in &rec.renumbered {
            out.push(Entry {
                file: file.clone(),
                chapter: chapter.clone(),
                kind: "renumbered",
                id: r.id.clone(),
                label: r.label(),
                reason: "both sides added this number: the merged branch's got another, and what refers to it is still to follow".into(),
                ours: r.from.to_string(),
                theirs: r.to.to_string(),
            });
        }
    }
    Ok(out)
}

/// What settling did.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Settled {
    /// Entries still open in the project.
    pub remaining: usize,
    /// Files with nothing open left (from the project's root): for `git add`.
    pub done: Vec<String>,
    /// Whether the side file is still there.
    pub side_file: bool,
}

fn remaining(side: &SideFile) -> usize {
    side.files.values().map(|r| r.conflicts.len() + r.renumbered.len()).sum()
}

/// Settles conflict `id` of `file` as `choice`: the file merged again with it, written, the conflict taken out of the
/// side file. Refused, nothing written, when the file isn't as the driver (or the last settling) left it: it was
/// edited, or settled by hand (`forget` takes it out of the side file then).
pub fn settle(project: &Path, file: &str, ids: &[String], choice: Choice) -> Result<Settled> {
    let mut side = read(project)?.ok_or_else(|| bad("no merge conflicts are recorded (build/merge-conflicts.json)"))?;
    let rec = side.files.get(file).cloned().ok_or_else(|| bad(format!("no merge conflicts are recorded for {file}")))?;
    for id in ids {
        if !rec.conflicts.iter().any(|c| &c.id == id) {
            return Err(bad(format!("{file} has no open conflict {id:?}")));
        }
    }
    let path = crate::paths::join_rel(project, file);
    let now = merge_record(file, &rec, &rec.choices).ok_or_else(|| bad(format!("{file}: its recorded versions can't be merged again")))?;
    let disk = std::fs::read(&path).map_err(|e| bad(format!("{file} can't be read: {e}")))?;
    if disk != now.bytes {
        return Err(bad(format!(
            "{file} isn't as the merge left it (edited or settled by hand since): nothing was changed; settle the rest by hand and take it out of the list (Forget)"
        )));
    }
    let mut choices = rec.choices.clone();
    for id in ids {
        choices.insert(id.clone(), choice);
    }
    let after = merge_record(file, &rec, &choices).ok_or_else(|| bad(format!("{file}: its recorded versions can't be merged again")))?;
    crate::atomic::write(&path, &after.bytes)?;
    let mut rec = rec;
    rec.conflicts = after.conflicts.into_iter().filter(|c| !choices.contains_key(&c.id)).collect();
    rec.choices = choices;
    let mut done = Vec::new();
    if rec.open() {
        side.files.insert(file.to_string(), rec);
    } else {
        side.files.remove(file);
        done.push(file.to_string());
    }
    let there = write(project, &side)?;
    Ok(Settled { remaining: remaining(&side), done, side_file: there })
}

/// Takes `file` out of the side file as it is (settled by hand).
pub fn forget(project: &Path, file: &str) -> Result<Settled> {
    let mut side = read(project)?.ok_or_else(|| bad("no merge conflicts are recorded (build/merge-conflicts.json)"))?;
    let done = side.files.remove(file).map(|_| vec![file.to_string()]).ok_or_else(|| bad(format!("no merge conflicts are recorded for {file}")))?;
    let there = write(project, &side)?;
    Ok(Settled { remaining: remaining(&side), done, side_file: there })
}

/// Takes renumbered entries whose references followed out of the side file (`followed`: file and entry id).
pub fn references_followed(project: &Path, followed: &[(String, String)]) -> Result<Settled> {
    let mut side = read(project)?.ok_or_else(|| bad("no merge conflicts are recorded (build/merge-conflicts.json)"))?;
    let mut done = Vec::new();
    for (file, id) in followed {
        let Some(rec) = side.files.get_mut(file) else { continue };
        rec.renumbered.retain(|r| &r.id != id);
        if !rec.open() {
            side.files.remove(file);
            done.push(file.clone());
        }
    }
    let there = write(project, &side)?;
    Ok(Settled { remaining: remaining(&side), done, side_file: there })
}
