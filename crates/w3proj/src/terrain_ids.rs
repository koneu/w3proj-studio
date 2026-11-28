//! Creation numbers (`editorId`; a version-13 doodad's `trailer[0]`; a region's `index`) in the split terrain layout
//! (`terrain_layout`). Scripts refer to them (`gg_unit_hfoo_0012`, `gg_dest_…`), so an existing number never changes.
//!
//! **Allocation** is the app's (`app/src/lib/terrain/creationids.ts`, one function for every new object): in a split
//! project a new object gets the lowest number of its subterrain's `idRange` that no object of its kind namespace uses
//! map-wide; when the ranges are full, the lowest free one in the next block of 10000 above every range
//! (`block_of`). Kind namespaces as the flat files have them: units and items one (`war3mapUnits.doo`), doodads and
//! destructables one (`war3map.doo`), regions one (`war3map.w3r`).
//!
//! **Recording a new range** happens here, when the object is saved (`terrain_layout::write_flat`): a number that is
//! new in the write and lies above every range gets its block recorded for the subterrain holding the object
//! (`record_new`). So `terrain.json` is written under the same lock as the objects, and a range nobody saved an object
//! in is never recorded.
//!
//! **Checking** (`check`, `w3proj terrain check`): numbers found twice in one kind namespace and ranges that overlap are
//! errors, except numbers `terrain.json` lists as kept twice (`objects.<kind>.importedTwice`: the imported map had them
//! so), which are information; numbers outside their subterrain's ranges are information only (an object moved over a
//! seam keeps its number, and an imported map's numbers lie anywhere).

use std::collections::BTreeMap;
use std::path::Path;

use serde::Serialize;

use crate::terrain_layout::{self as tl, Layout, RangeOverlap, Subterrain};
use crate::terrain_objects::{self as objects, Kind};
use crate::{Error, Result};

/// How large an id range is, and what its start is a multiple of: the i-th subterrain of a first split gets
/// `[i · 10000, i · 10000 + 9999]` (i from 1), a range added later the next block above every range.
pub const BLOCK: u32 = 10000;

/// The block of `BLOCK` numbers holding `n`, never reaching 4294967295 (not an assignment).
pub fn block_of(n: u32) -> [u32; 2] {
    let lo = n / BLOCK * BLOCK;
    [lo, lo.saturating_add(BLOCK - 1).min(u32::MAX - 1)]
}

/// Records the ranges new creation numbers were allocated in (`new`: number and the index of the subterrain holding
/// its object): a number above every range of every subterrain gets its block (`block_of`) added to its subterrain's
/// ranges. A number inside a range, or below the highest one (a number typed by hand, an imported one), records
/// nothing. 0 and 4294967295 never do.
pub fn record_new(subs: &mut [Subterrain], new: impl IntoIterator<Item = (u32, usize)>) {
    for (n, i) in new {
        // 0 and 4294967295 record nothing for any kind (a region 0 lies below every range anyway).
        if !objects::assigned(Kind::Units, n) || i >= subs.len() {
            continue;
        }
        let top = subs.iter().flat_map(|s| s.id_ranges.iter().map(|r| r[1])).max();
        if top.is_some_and(|t| n <= t) {
            continue;
        }
        let mut block = block_of(n);
        // A range ending inside n's block (one written by hand): the new range starts after it.
        if let Some(t) = top {
            block[0] = block[0].max(t + 1);
        }
        subs[i].id_ranges.push(block);
        subs[i].id_ranges.sort();
    }
}

/// A creation number found more than once in one kind namespace: the files holding it (relative to the project; a
/// file twice when it holds the number twice).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Duplicate {
    pub kind: &'static str,
    pub number: u32,
    pub files: Vec<String>,
    /// Every object holding it: file, index, type, position, exact copies (`fix_plan`'s groups).
    pub members: Vec<FixMember>,
}

/// Objects of one kind in one subterrain whose numbers lie outside its ranges: how many, the lowest few.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Outside {
    pub subterrain: String,
    pub kind: &'static str,
    pub count: usize,
    pub examples: Vec<u32>,
}

/// What `check` found.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Report {
    /// Numbers found twice that `terrain.json` doesn't list as kept: errors (a Git merge's, a copied file).
    pub duplicates: Vec<Duplicate>,
    /// Information only: numbers found twice that `terrain.json` lists as kept (`objects.<kind>.importedTwice`): the
    /// imported map had them so, and they are written back as they came.
    pub kept: Vec<Duplicate>,
    pub overlaps: Vec<RangeOverlap>,
    /// Information only: moved objects and imported maps have numbers outside their subterrain's ranges.
    pub outside: Vec<Outside>,
    /// How many assigned numbers were checked.
    pub numbers: usize,
}

impl Report {
    /// Whether it found an error (a number twice, ranges that overlap).
    pub fn has_errors(&self) -> bool {
        !self.duplicates.is_empty() || !self.overlaps.is_empty()
    }

    /// The report as lines of text: errors, then information, then a summary line.
    pub fn lines(&self) -> Vec<String> {
        let mut out = Vec::new();
        let group = |out: &mut Vec<String>, d: &Duplicate, what: &str, why: &str| {
            let place = match d.files.as_slice() {
                [first, rest @ ..] if rest.iter().all(|f| f == first) => format!("{} times in {first}", d.files.len()),
                _ => format!("in {}", d.files.join(" and ")),
            };
            out.push(format!("{what}: creation number {} ({}) is {place}{why}", d.number, d.kind));
            for m in &d.members {
                let at = m.x.zip(m.y).map(|(x, y)| format!(" at ({x:.0}, {y:.0})")).unwrap_or_default();
                let copy = m.copy_of.map(|c| format!(", an exact copy of [{c}]")).unwrap_or_default();
                out.push(format!("  {} [{}] {}{at}{copy}", m.file, m.index, m.id));
            }
        };
        for d in &self.duplicates {
            group(&mut out, d, "error", "");
        }
        if !self.duplicates.is_empty() {
            out.push(format!("fix: {}", objects::FIX_HINT));
        }
        for o in &self.overlaps {
            out.push(format!("error: {o}"));
        }
        for d in &self.kept {
            group(&mut out, d, "info", " (the imported map has it so; terrain.json keeps it, fix-ids still renumbers it)");
        }
        for o in &self.outside {
            let more = if o.count > o.examples.len() { ", …" } else { "" };
            let list = o.examples.iter().map(u32::to_string).collect::<Vec<_>>().join(", ");
            out.push(format!("info: {} {} in \"{}\" have numbers outside its idRange ({list}{more})", o.count, o.kind, o.subterrain));
        }
        out.push(format!(
            "{} creation numbers checked: {} found twice, {} kept twice as imported (information), {} overlapping ranges, {} outside their subterrain's ranges (information)",
            self.numbers,
            self.duplicates.len(),
            self.kept.len(),
            self.overlaps.len(),
            self.outside.iter().map(|o| o.count).sum::<usize>()
        ));
        out
    }
}

/// How many numbers `Outside` lists.
const EXAMPLES: usize = 5;

/// Checks a split layout's files (relative to `map/`): numbers twice per kind namespace, overlapping ranges, numbers
/// outside their subterrain's ranges. Whatever stops the files being read (a `terrain.json` or object file that can't
/// be read, rectangles that overlap, …) is an error.
pub fn check_files(files: &BTreeMap<String, Vec<u8>>) -> Result<Report> {
    let bytes = files.get(tl::LAYOUT_FILE).ok_or_else(|| Error::Project(format!("map/{} is missing", tl::LAYOUT_FILE)))?;
    let layout = Layout::parse_unchecked(bytes)?;
    layout.check_shape()?;
    let numbers = objects::sub_numbers(&layout.objects, &layout.subterrains, &|p| files.get(p).cloned())?;
    let mut seen: BTreeMap<(Kind, u32), Vec<String>> = BTreeMap::new();
    let mut outside: BTreeMap<(usize, Kind), Vec<u32>> = BTreeMap::new();
    for n in &numbers {
        seen.entry((n.kind, n.number)).or_default().push(format!("map/{}", n.path));
        if !layout.subterrains[n.sub].id_ranges.iter().any(|r| r[0] <= n.number && n.number <= r[1]) {
            outside.entry((n.sub, n.kind)).or_default().push(n.number);
        }
    }
    let (kept, duplicates): (Vec<Duplicate>, Vec<Duplicate>) = seen
        .into_iter()
        .filter(|(_, f)| f.len() > 1)
        .map(|((kind, number), files)| Duplicate { kind: kind.name(), number, files, members: Vec::new() })
        .partition(|d| layout.objects.twice.iter().any(|(k, ns)| k.name() == d.kind && ns.contains(&d.number)));
    let outside = outside
        .into_iter()
        .map(|((sub, kind), mut ns)| {
            ns.sort_unstable();
            Outside { subterrain: layout.subterrains[sub].name.clone(), kind: kind.name(), count: ns.len(), examples: ns.into_iter().take(EXAMPLES).collect() }
        })
        .collect();
    Ok(Report { duplicates, kept, overlaps: layout.range_overlaps(), outside, numbers: numbers.len() })
}

/// A project's creation numbers: `check_files` on a split project's `map/terrain/`; a flat project's object files for
/// numbers found twice (it has no ranges). Each number found twice lists every object holding it (`fix_plan`).
pub fn check(project: &Path) -> Result<Report> {
    let map_dir = project.join(crate::project::MAP_DIR);
    let split = tl::is_split_on_disk(&map_dir)?;
    let mut report = if split {
        check_files(&tl::read_layout_files(&map_dir)?)?
    } else {
        let mut numbers = 0;
        for kind in objects::KINDS {
            match std::fs::read(map_dir.join(kind.flat())) {
                Ok(b) => numbers += objects::flat_numbers(kind, &b, [0.0, 0.0])?.len(),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(Error::Project(format!("map/{} can't be read: {e}", kind.flat()))),
            }
        }
        Report { numbers, ..Report::default() }
    };
    let groups = fix_plan(project, None)?.groups;
    if groups.is_empty() {
        return Ok(report);
    }
    // A flat project keeps no list: every number found twice is one to fix.
    if !split {
        report.duplicates = groups.iter().map(|g| Duplicate { kind: g.kind, number: g.number, files: g.members.iter().map(|m| m.file.clone()).collect(), members: Vec::new() }).collect();
    }
    for d in report.duplicates.iter_mut().chain(report.kept.iter_mut()) {
        if let Some(g) = groups.iter().find(|g| g.kind == d.kind && g.number == d.number) {
            d.members = g.members.clone();
        }
    }
    Ok(report)
}

// ---- fixing creation numbers found twice (Fix Duplicate Creation Numbers…, `w3proj terrain fix-ids`) ----

/// What to do with the members of a creation number found twice. Nothing changes without one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FixMode {
    /// Every member but the first (the lowest index) gets the next free number.
    Renumber,
    /// Members that are exact copies of an earlier member (every field alike but the number) are removed; the others
    /// stay and are reported.
    DeleteCopies,
}

impl FixMode {
    pub fn name(self) -> &'static str {
        match self {
            FixMode::Renumber => "renumber",
            FixMode::DeleteCopies => "deleteCopies",
        }
    }
}

/// One member of a group (`FixGroup`) and what the fix does with it.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FixMember {
    /// The file holding it, relative to the project (a split project: its subterrain's file).
    pub file: String,
    /// Its index in the flat file's list (a split project: in the merged list, `w3proj terrain merge`'s).
    pub index: usize,
    pub id: String,
    pub x: Option<f64>,
    pub y: Option<f64>,
    /// The index of an earlier member it is an exact copy of.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub copy_of: Option<usize>,
    /// "keep" (the first, and every member without a fix chosen), "renumber", "delete", or "stays" (not an exact
    /// copy: Delete Copies leaves it, still sharing the number).
    pub action: &'static str,
    /// Its new number ("renumber").
    #[serde(skip_serializing_if = "Option::is_none")]
    pub to: Option<u32>,
}

/// The objects of one kind namespace sharing a creation number.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct FixGroup {
    pub kind: &'static str,
    pub number: u32,
    pub members: Vec<FixMember>,
}

/// What `fix_plan` found and would do; `files` is what `fix_write` writes.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FixPlan {
    pub mode: Option<&'static str>,
    pub groups: Vec<FixGroup>,
    pub renumbered: usize,
    pub deleted: usize,
    /// Members still sharing a number with another after the fix (Delete Copies: those that differ).
    pub still_twice: usize,
    /// Object files that are kept raw (their codec couldn't read them): not checked.
    pub unchecked: Vec<String>,
    /// The new files, relative to the project. A flat project's are JSON to be written in its codec's form.
    #[serde(skip)]
    pub files: BTreeMap<String, Vec<u8>>,
}

impl FixPlan {
    /// The plan as lines of text: per group its members and what happens to them, then a summary line.
    pub fn lines(&self) -> Vec<String> {
        let mut out = Vec::new();
        for g in &self.groups {
            out.push(format!("creation number {} ({}) is on {} objects:", g.number, g.kind, g.members.len()));
            for m in &g.members {
                let at = match (m.x, m.y) {
                    (Some(x), Some(y)) => format!(" at ({x:.0}, {y:.0})"),
                    _ => String::new(),
                };
                let copy = m.copy_of.map(|c| format!(", an exact copy of [{c}]")).unwrap_or_default();
                let what = match (m.action, m.to) {
                    ("renumber", Some(n)) => format!(": gets {n}"),
                    ("delete", _) => ": deleted".into(),
                    ("stays", _) => ": stays (not an exact copy)".into(),
                    _ => String::new(),
                };
                out.push(format!("  {} [{}] {}{at}{copy}{what}", m.file, m.index, m.id));
            }
        }
        let total: usize = self.groups.iter().map(|g| g.members.len()).sum();
        out.push(match self.mode {
            None => format!("{} creation numbers found twice, on {total} objects (--renumber or --delete-copies says what to do)", self.groups.len()),
            Some(_) => format!("{} creation numbers found twice, on {total} objects: {} renumbered, {} deleted, {} still sharing a number", self.groups.len(), self.renumbered, self.deleted, self.still_twice),
        });
        for u in &self.unchecked {
            out.push(format!("not checked: {u} is kept raw"));
        }
        out
    }
}

/// Every creation number found more than once in a project, flat or split, with all its members, and (`mode`) what
/// fixing them does: the new files are in the plan, nothing is written. Renumbering gives each member but the first the
/// lowest free number of its subterrain's ranges that no object of its kind namespace uses (the ranges full: above
/// every range, recorded in `terrain.json` as `record_new` does), in a flat map the next above the highest number in
/// use; never 0 or 4294967295. A fix of a split project with subterrains closed is refused (it rewrites any of them).
pub fn fix_plan(project: &Path, mode: Option<FixMode>) -> Result<FixPlan> {
    let map_dir = project.join(crate::project::MAP_DIR);
    let mut plan = FixPlan { mode: mode.map(FixMode::name), ..FixPlan::default() };
    // The flat files (kind → bytes), and for a split project its layout.
    let mut flats: objects::Flats = BTreeMap::new();
    let mut split: Option<Layout> = None;
    if tl::is_split_on_disk(&map_dir)? {
        let files = tl::read_layout_files(&map_dir)?;
        // Overlapping ranges don't stop the list (Check Terrain IDs reports both); a fix waits for them to be re-assigned.
        let layout = Layout::parse_unchecked(files.get(tl::LAYOUT_FILE).ok_or_else(|| Error::Project(format!("map/{} is missing", tl::LAYOUT_FILE)))?)?;
        layout.check_shape()?;
        if mode.is_some() && !layout.range_overlaps().is_empty() {
            return Err(Error::Project(format!("{}: re-assign them first (Re-assign Overlapping ID Ranges…, `w3proj terrain fix-ids --ranges`)", layout.range_overlaps()[0])));
        }
        if mode.is_some() && crate::terrain_open::of_map_dir(&map_dir, &layout)?.is_some() {
            return Err(Error::Project("some subterrains are closed, and the fix may change any of them: open them all (Open Subterrains…) first".into()));
        }
        flats = objects::assemble_twice_ok(&layout.objects, &layout.subterrains, &|p| files.get(p).cloned())?;
        split = Some(layout);
    } else {
        for kind in objects::KINDS {
            match std::fs::read(map_dir.join(kind.flat())) {
                Ok(b) => {
                    flats.insert(kind, b);
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    if map_dir.join(kind.raw()).exists() {
                        plan.unchecked.push(format!("map/{}", kind.raw()));
                    }
                }
                Err(e) => return Err(Error::Project(format!("map/{} can't be read: {e}", kind.flat()))),
            }
        }
    }
    let offset = split.as_ref().map(|l| l.offset()).unwrap_or([0.0, 0.0]);
    let mut subs: Vec<Subterrain> = split.as_ref().map(|l| l.subterrains.clone()).unwrap_or_default();
    let changed = fix_flats(&flats, mode, split.is_some(), &mut subs, offset, &mut plan)?;
    if changed.is_empty() {
        return Ok(plan);
    }
    match split {
        None => {
            for (kind, bytes) in changed {
                plan.files.insert(format!("{}/{}", crate::project::MAP_DIR, kind.flat()), bytes);
            }
        }
        Some(mut layout) => {
            let (heads, sliced) = objects::slice(&changed, &subs, offset, Some(&layout.objects.twice))?;
            let disk = |rel: &str| std::fs::read(crate::paths::join_rel(&map_dir, rel)).ok();
            for (rel, bytes) in sliced {
                if disk(&rel).as_deref() != Some(bytes.as_slice()) {
                    plan.files.insert(format!("{}/{rel}", crate::project::MAP_DIR), bytes);
                }
            }
            // The numbers kept twice follow the content: one the fix took apart is no longer listed.
            let mut twice = layout.objects.twice.clone();
            for kind in changed.keys() {
                match heads.twice.get(kind) {
                    Some(ns) => twice.insert(*kind, ns.clone()),
                    None => twice.remove(kind),
                };
            }
            if subs != layout.subterrains || twice != layout.objects.twice {
                layout.subterrains = subs;
                layout.objects.twice = twice;
                plan.files.insert(format!("{}/{}", crate::project::MAP_DIR, tl::LAYOUT_FILE), layout.to_json()?);
            }
        }
    }
    Ok(plan)
}

/// The groups of numbers found twice in `flats` and what `mode` does with them, added to `plan`; the changed flat files.
/// `split`: a split project's (its subterrains `subs`, whose ranges a renumber may extend, on a canvas at `offset`).
fn fix_flats(flats: &objects::Flats, mode: Option<FixMode>, split: bool, subs: &mut [Subterrain], offset: [f32; 2], plan: &mut FixPlan) -> Result<objects::Flats> {
    let mut changed: objects::Flats = BTreeMap::new();
    for (&kind, bytes) in flats {
        let twins = objects::flat_twins(kind, bytes)?;
        if twins.is_empty() {
            continue;
        }
        let mut used: std::collections::HashSet<u32> = objects::flat_numbers(kind, bytes, offset)?.into_iter().map(|(n, _, _)| n).collect();
        let mut renumber: Vec<(usize, u32)> = Vec::new();
        let mut delete: Vec<usize> = Vec::new();
        for t in twins {
            let mut members = Vec::with_capacity(t.members.len());
            for (m, tw) in t.members.into_iter().enumerate() {
                let sub = tw.x.zip(tw.y).map(|(x, y)| objects::owner(subs, offset, x, y)).unwrap_or(0);
                let file = match split {
                    true => format!("{}/{}", crate::project::MAP_DIR, subs[sub].object_path(kind)),
                    false => format!("{}/{}", crate::project::MAP_DIR, kind.flat()),
                };
                let (action, to) = match mode {
                    _ if m == 0 => ("keep", None),
                    None => ("keep", None),
                    Some(FixMode::DeleteCopies) if tw.copy_of.is_some() => ("delete", None),
                    Some(FixMode::DeleteCopies) => ("stays", None),
                    Some(FixMode::Renumber) => {
                        let n = if split { next_in_subterrain(subs, sub, &used)? } else { next_above(kind, &used)? };
                        used.insert(n);
                        ("renumber", Some(n))
                    }
                };
                match (action, to) {
                    ("renumber", Some(n)) => {
                        renumber.push((tw.index, n));
                        plan.renumbered += 1;
                    }
                    ("delete", _) => {
                        delete.push(tw.index);
                        plan.deleted += 1;
                    }
                    ("stays", _) => plan.still_twice += 1,
                    _ => {}
                }
                members.push(FixMember { file, index: tw.index, id: tw.id, x: tw.x, y: tw.y, copy_of: tw.copy_of, action, to });
            }
            // Delete Copies: the first stays sharing its number when a member that differs stays too.
            if members.iter().any(|m| m.action == "stays") {
                plan.still_twice += 1;
            }
            plan.groups.push(FixGroup { kind: kind.name(), number: t.number, members });
        }
        if !renumber.is_empty() || !delete.is_empty() {
            changed.insert(kind, objects::flat_fixed(kind, bytes, &renumber, &delete)?);
        }
    }
    Ok(changed)
}

/// Writes a plan's files (`fix_plan`), relative to the project, as they are (a flat project's object files as JSON:
/// the backend writes them in their codec's form instead). The paths written.
pub fn fix_write(project: &Path, plan: &FixPlan) -> Result<Vec<String>> {
    let mut out = Vec::new();
    for (rel, bytes) in &plan.files {
        if crate::project::write_if_changed(&crate::paths::join_rel(project, rel), bytes)? {
            out.push(rel.clone());
        }
    }
    Ok(out)
}

/// The next free number above every number of the kind in use (a flat map): never 0 or 4294967295.
fn next_above(kind: Kind, used: &std::collections::HashSet<u32>) -> Result<u32> {
    let top = used.iter().copied().filter(|n| objects::assigned(kind, *n)).max().unwrap_or(0);
    top.checked_add(1).filter(|n| *n != u32::MAX).ok_or_else(|| Error::Project(format!("no creation number is left above {top}")))
}

/// The lowest free number in subterrain `sub`'s ranges; the ranges full, the lowest free above every range, whose
/// block is then recorded for it (`record_new`).
fn next_in_subterrain(subs: &mut [Subterrain], sub: usize, used: &std::collections::HashSet<u32>) -> Result<u32> {
    let free = |n: &u32| objects::assigned(Kind::Units, *n) && !used.contains(n);
    if let Some(n) = subs[sub].id_ranges.iter().find_map(|r| (r[0]..=r[1]).find(free)) {
        return Ok(n);
    }
    let top = subs.iter().flat_map(|s| s.id_ranges.iter().map(|r| r[1])).max().unwrap_or(0);
    let n = (top.saturating_add(1)..u32::MAX).find(free).ok_or_else(|| Error::Project("no creation number is left above every id range".into()))?;
    record_new(subs, [(n, sub)]);
    Ok(n)
}

// ---- re-assigning overlapping id ranges (Re-assign Overlapping ID Ranges…, `w3proj terrain fix-ids --ranges`) ----
//
// Two branches that each add a range block (to one subterrain, or each to its own) merge textually into ranges that
// overlap, and the objects each placed in its block share numbers. The fix keeps the first subterrain's range (in
// `subterrains[]` order) and gives the later one a fresh range above every range, as long as the old one, whose start
// is a multiple of `BLOCK` and that holds no number in use; every object of the later subterrain's files with a number
// in the old range gets the number at the same place of the new one. Two overlapping ranges of one subterrain become
// one (its objects can't be told apart by side). What refers to a creation number follows it:
//
// - the generated globals scripts call placed units, items and destructables by, `gg_unit_hfoo_0012`,
//   `gg_item_ratc_0005`, `gg_dest_LTlt_0118` (object type and number, at least four digits), in every text file under
//   `map/` but the terrain's: GUI triggers' parameters, custom-text triggers and script items, the custom script header
//   (`map/triggers/`), a kept map script (`war3map.j`, `war3map.lua`), imported scripts;
// - a unit's `waygate`, which names the region it leads to by the region's number (`index`).
//
// Regions are called by their names in scripts (`gg_rct_…`), cameras and sounds too; nothing else holds a creation
// number. Refused, nothing changed: when such a reference could mean an object of either side (the same type and
// number on both after the merge), when a file that isn't text (a trigger file kept raw, `war3map.wtg`) holds a
// reference to a moved number, with subterrains closed, and when no fresh range is left below 4294967295. A generated
// map script (out of git, `build/derived/`) is made again from the triggers by the next save; `w3proj pack` refuses
// it until then.

/// A range given a fresh place (`RangePlan`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct RangeMove {
    pub subterrain: String,
    pub from: [u32; 2],
    pub to: [u32; 2],
    /// The subterrain whose range it overlapped (and keeps its own).
    pub overlapped: String,
}

/// An object given a new creation number (`RangePlan`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct RangeRenumbered {
    pub kind: &'static str,
    /// Its subterrain's file, relative to the project.
    pub file: String,
    pub id: String,
    pub from: u32,
    pub to: u32,
}

/// A reference that follows a new number: in a file (relative to the project) the name `from` becomes `to`, `count`
/// times; a waygate (`file` the units' file): `from` and `to` are the region numbers.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct RangeReference {
    pub file: String,
    pub from: String,
    pub to: String,
    pub count: usize,
}

/// What re-assigning overlapping ranges does (`ranges_plan`); `files` is what `write_plan_files` writes.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RangePlan {
    /// The overlaps found (empty: nothing to do).
    pub overlaps: Vec<RangeOverlap>,
    /// Subterrains whose own overlapping ranges became one: name, ranges afterwards.
    pub joined: Vec<(String, Vec<[u32; 2]>)>,
    pub moves: Vec<RangeMove>,
    pub renumbered: Vec<RangeRenumbered>,
    pub references: Vec<RangeReference>,
    pub waygates: Vec<RangeReference>,
    /// Creation numbers still found twice afterwards (objects moved over a seam keep theirs): Fix Duplicate Creation
    /// Numbers… renumbers them.
    pub still_twice: usize,
    /// What else to know (a generated map script made again by the next save).
    pub notes: Vec<String>,
    #[serde(skip)]
    pub files: BTreeMap<String, Vec<u8>>,
}

impl RangePlan {
    /// The plan as lines of text, then a summary line.
    pub fn lines(&self) -> Vec<String> {
        let mut out = Vec::new();
        for o in &self.overlaps {
            out.push(format!("{o}"));
        }
        for (name, ranges) in &self.joined {
            out.push(format!("\"{name}\": its overlapping ranges become {}", ranges.iter().map(|r| format!("{}–{}", r[0], r[1])).collect::<Vec<_>>().join(", ")));
        }
        for m in &self.moves {
            out.push(format!("\"{}\": range {}–{} (overlapping \"{}\"'s) moves to {}–{}", m.subterrain, m.from[0], m.from[1], m.overlapped, m.to[0], m.to[1]));
        }
        for r in &self.renumbered {
            out.push(format!("  {} {} {}: {} → {}", r.file, r.kind, r.id, r.from, r.to));
        }
        for r in &self.references {
            out.push(format!("  {}: {} → {}{}", r.file, r.from, r.to, if r.count > 1 { format!(" ({} times)", r.count) } else { String::new() }));
        }
        for w in &self.waygates {
            out.push(format!("  {}: a waygate to region {} → {}{}", w.file, w.from, w.to, if w.count > 1 { format!(" ({} units)", w.count) } else { String::new() }));
        }
        out.extend(self.notes.iter().cloned());
        out.push(if self.overlaps.is_empty() {
            "no id ranges overlap".to_string()
        } else {
            let refs: usize = self.references.iter().map(|r| r.count).sum::<usize>() + self.waygates.iter().map(|w| w.count).sum::<usize>();
            let twice = if self.still_twice > 0 { format!("; {} creation numbers are still found twice (Fix Duplicate Creation Numbers… renumbers them)", self.still_twice) } else { String::new() };
            format!("{} overlapping id ranges: {} ranges moved, {} joined, {} objects renumbered, {refs} references follow{twice}", self.overlaps.len(), self.moves.len(), self.joined.len(), self.renumbered.len())
        });
        out
    }
}

/// The kind namespace a generated global's prefix names: units and items share war3mapUnits.doo's, destructables are
/// war3map.doo's.
fn namespace_of(prefix: &str) -> Kind {
    if prefix == "dest" {
        Kind::Doodads
    } else {
        Kind::Units
    }
}

/// One generated global (`gg_unit_hfoo_0012`) found in bytes: where, its prefix ("unit", "item", "dest"), type, number.
struct Global<'a> {
    start: usize,
    end: usize,
    prefix: &'a str,
    id: &'a [u8],
    number: u32,
}

fn word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

/// Every generated global of a placed unit, item or destructable in `bytes`, as scripts name them: `gg_`, the prefix,
/// `_`, the four bytes of the type, `_`, the number with at least four digits (`{:04}`), a whole word.
fn globals(bytes: &[u8]) -> Vec<Global<'_>> {
    let mut out = Vec::new();
    let mut at = 0;
    while let Some(p) = bytes[at..].windows(3).position(|w| w == b"gg_").map(|p| p + at) {
        at = p + 3;
        if p > 0 && word(bytes[p - 1]) {
            continue;
        }
        let Some(prefix) = ["unit", "item", "dest"].into_iter().find(|x| bytes[p + 3..].starts_with(x.as_bytes()) && bytes.get(p + 7) == Some(&b'_')) else { continue };
        let (id_at, digits_at) = (p + 8, p + 13);
        if bytes.len() < digits_at || bytes[digits_at - 1] != b'_' {
            continue;
        }
        let digits = bytes[digits_at..].iter().take_while(|b| b.is_ascii_digit()).count();
        let end = digits_at + digits;
        if digits == 0 || bytes.get(end).is_some_and(|b| word(*b)) {
            continue;
        }
        let Some(number) = std::str::from_utf8(&bytes[digits_at..end]).ok().and_then(|d| d.parse::<u32>().ok()).filter(|n| format!("{n:04}").len() == digits) else { continue };
        out.push(Global { start: p, end, prefix, id: &bytes[id_at..id_at + 4], number });
        at = end;
    }
    out
}

/// Every file under `dir` (sorted, recursively; not following links), relative to `base` with `/`, skipping `skip`
/// (relative paths of folders).
fn files_under(base: &Path, dir: &Path, skip: &[&str], out: &mut Vec<String>) -> Result<()> {
    let mut entries: Vec<std::fs::DirEntry> = std::fs::read_dir(dir).map_err(|e| Error::Project(format!("{} can't be read: {e}", dir.display())))?.collect::<std::io::Result<_>>().map_err(|e| Error::Project(format!("{} can't be read: {e}", dir.display())))?;
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        let path = e.path();
        let rel = path.strip_prefix(base).map(|p| p.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect::<Vec<_>>().join("/")).unwrap_or_default();
        let ty = e.file_type().map_err(|err| Error::Project(format!("{} can't be read: {err}", path.display())))?;
        if ty.is_dir() {
            if !skip.contains(&rel.as_str()) {
                files_under(base, &path, skip, out)?;
            }
        } else if ty.is_file() {
            out.push(rel);
        }
    }
    Ok(())
}

/// Ranges of one subterrain, sorted, those that overlap made one.
fn joined_ranges(ranges: &[[u32; 2]]) -> Vec<[u32; 2]> {
    let mut sorted = ranges.to_vec();
    sorted.sort();
    let mut out: Vec<[u32; 2]> = Vec::new();
    for r in sorted {
        match out.last_mut() {
            Some(last) if r[0] <= last[1] => last[1] = last[1].max(r[1]),
            _ => out.push(r),
        }
    }
    out
}

/// What re-assigning a split project's overlapping id ranges does (see above), with the new files; nothing is written.
/// A flat project, or one whose ranges don't overlap, gives an empty plan. A refusal is an `Error::Project` starting
/// "refused: ".
pub fn ranges_plan(project: &Path) -> Result<RangePlan> {
    let map_dir = project.join(crate::project::MAP_DIR);
    let mut plan = RangePlan::default();
    if !tl::is_split_on_disk(&map_dir)? {
        return Ok(plan);
    }
    let files = tl::read_layout_files(&map_dir)?;
    let mut layout = Layout::parse_unchecked(files.get(tl::LAYOUT_FILE).ok_or_else(|| Error::Project(format!("map/{} is missing", tl::LAYOUT_FILE)))?)?;
    layout.check_shape()?;
    plan.overlaps = layout.range_overlaps();
    if plan.overlaps.is_empty() {
        return Ok(plan);
    }
    let refused = |m: String| Error::Project(format!("refused: {m}; nothing was changed"));
    if crate::terrain_open::of_map_dir(&map_dir, &layout)?.is_some() {
        return Err(refused("some subterrains are closed, and the fix may change any of them: open them all (Open Subterrains…) first".into()));
    }
    let mut subs = layout.subterrains.clone();
    for s in &mut subs {
        let joined = joined_ranges(&s.id_ranges);
        let mut sorted = s.id_ranges.clone();
        sorted.sort();
        if joined != sorted {
            plan.joined.push((s.name.clone(), joined.clone()));
        }
        s.id_ranges = joined;
    }
    let entries = objects::sub_entries(&layout.objects, &subs, &|p| files.get(p).cloned())?;
    let used: std::collections::BTreeSet<u32> = entries.iter().map(|e| e.number).collect();
    let mut top = subs.iter().flat_map(|s| s.id_ranges.iter().map(|r| r[1])).max().unwrap_or(0);
    // Per subterrain, the moved ranges: old → new start.
    let mut moved: Vec<Vec<([u32; 2], u32)>> = vec![Vec::new(); subs.len()];
    for i in 0..subs.len() {
        for k in 0..subs[i].id_ranges.len() {
            let r = subs[i].id_ranges[k];
            let Some(j) = (0..i).find(|&j| subs[j].id_ranges.iter().any(|q| q[0] <= r[1] && r[0] <= q[1])) else { continue };
            let len = r[1] - r[0];
            let none_left = || refused(format!("no fresh range of {} numbers is left below 4294967295 for \"{}\"", u64::from(len) + 1, subs[i].name));
            // The lowest start that is a multiple of BLOCK above every range, whose range holds no number in use.
            let mut start = (top / BLOCK).checked_add(1).and_then(|b| b.checked_mul(BLOCK)).ok_or_else(none_left)?;
            loop {
                let end = start.checked_add(len).filter(|e| *e < u32::MAX).ok_or_else(none_left)?;
                match used.range(start..=end).next_back() {
                    None => break,
                    Some(&n) => start = (n / BLOCK).checked_add(1).and_then(|b| b.checked_mul(BLOCK)).ok_or_else(none_left)?,
                }
            }
            let to = [start, start + len];
            plan.moves.push(RangeMove { subterrain: subs[i].name.clone(), from: r, to, overlapped: subs[j].name.clone() });
            subs[i].id_ranges[k] = to;
            moved[i].push((r, start));
            top = top.max(to[1]);
        }
        subs[i].id_ranges.sort();
    }
    // The objects that move, and what the others keep: (namespace, type, number), the regions by number alone.
    let new_number = |e: &objects::SubEntry| -> Option<u32> {
        if !objects::assigned(e.kind, e.number) {
            return None;
        }
        moved[e.sub].iter().find(|(r, _)| r[0] <= e.number && e.number <= r[1]).map(|(r, s)| e.number - r[0] + s)
    };
    let mut follow: BTreeMap<(Kind, Vec<u8>, u32), u32> = BTreeMap::new();
    let mut stays: std::collections::BTreeSet<(Kind, Vec<u8>, u32)> = std::collections::BTreeSet::new();
    let (mut region_follow, mut region_stays): (BTreeMap<u32, u32>, std::collections::BTreeSet<u32>) = Default::default();
    let mut renumber: BTreeMap<(usize, Kind), BTreeMap<usize, u32>> = BTreeMap::new();
    for e in &entries {
        let file = format!("{}/{}", crate::project::MAP_DIR, subs[e.sub].object_path(e.kind));
        match new_number(e) {
            Some(n) => {
                plan.renumbered.push(RangeRenumbered { kind: e.kind.name(), file, id: e.id.clone(), from: e.number, to: n });
                renumber.entry((e.sub, e.kind)).or_default().insert(e.index, n);
                match e.kind {
                    Kind::Regions => region_follow.insert(e.number, n),
                    k => follow.insert((k, e.id.as_bytes().to_vec(), e.number), n),
                };
            }
            None => {
                match e.kind {
                    Kind::Regions => region_stays.insert(e.number),
                    k => stays.insert((k, e.id.as_bytes().to_vec(), e.number)),
                };
            }
        }
    }
    let mut ambiguous: Vec<String> = Vec::new();
    // Waygates: a unit leading to a moved region's number leads to its new one.
    let mut waygates: BTreeMap<(usize, Kind), BTreeMap<usize, u32>> = BTreeMap::new();
    let mut waygate_refs: BTreeMap<(String, u32, u32), usize> = BTreeMap::new();
    for e in entries.iter().filter(|e| e.kind == Kind::Units) {
        let Some(w) = e.waygate else { continue };
        let Some(&to) = region_follow.get(&w) else { continue };
        let file = format!("{}/{}", crate::project::MAP_DIR, subs[e.sub].object_path(Kind::Units));
        if region_stays.contains(&w) {
            ambiguous.push(format!("{file}: {} [{}]'s waygate leads to region {w}, which both sides have", e.id, e.index));
            continue;
        }
        waygates.entry((e.sub, Kind::Units)).or_default().insert(e.index, to);
        *waygate_refs.entry((file, w, to)).or_default() += 1;
    }
    plan.waygates = waygate_refs.into_iter().map(|((file, from, to), count)| RangeReference { file, from: from.to_string(), to: to.to_string(), count }).collect();
    // The generated globals in every file under map/ but the terrain's.
    let mut names: Vec<String> = Vec::new();
    files_under(&map_dir, &map_dir, &[tl::DIR], &mut names)?;
    let mut binary: Vec<String> = Vec::new();
    for rel in names {
        let path = crate::paths::join_rel(&map_dir, &rel);
        let bytes = std::fs::read(&path).map_err(|e| Error::Project(format!("map/{rel} can't be read: {e}")))?;
        let found: Vec<(Global, Option<u32>)> = globals(&bytes)
            .into_iter()
            .map(|g| {
                let key = (namespace_of(g.prefix), g.id.to_vec(), g.number);
                let to = follow.get(&key).copied();
                (g, to.map(|t| (t, stays.contains(&key))))
            })
            .filter_map(|(g, t)| match t {
                None => None,
                Some((_, true)) => {
                    ambiguous.push(format!("map/{rel}: {} could mean the object of either side (both have a {} numbered {})", String::from_utf8_lossy(&bytes[g.start..g.end]), String::from_utf8_lossy(g.id), g.number));
                    None
                }
                Some((to, false)) => Some((g, Some(to))),
            })
            .collect();
        if found.is_empty() {
            continue;
        }
        let text = !bytes.contains(&0) && std::str::from_utf8(&bytes).is_ok();
        if !text {
            binary.push(format!("map/{rel}"));
            continue;
        }
        let mut out = Vec::with_capacity(bytes.len() + 16 * found.len());
        let mut counts: BTreeMap<(String, String), usize> = BTreeMap::new();
        let mut last = 0;
        for (g, to) in &found {
            let to = to.expect("kept only those that follow");
            let new = format!("gg_{}_{}_{to:04}", g.prefix, String::from_utf8_lossy(g.id));
            out.extend_from_slice(&bytes[last..g.start]);
            out.extend_from_slice(new.as_bytes());
            last = g.end;
            *counts.entry((String::from_utf8_lossy(&bytes[g.start..g.end]).into_owned(), new)).or_default() += 1;
        }
        out.extend_from_slice(&bytes[last..]);
        let file = format!("{}/{rel}", crate::project::MAP_DIR);
        plan.references.extend(counts.into_iter().map(|((from, to), count)| RangeReference { file: file.clone(), from, to, count }));
        plan.files.insert(file, out);
    }
    if !ambiguous.is_empty() || !binary.is_empty() {
        let mut why: Vec<String> = Vec::new();
        if !ambiguous.is_empty() {
            let more = if ambiguous.len() > 8 { format!(", and {} more", ambiguous.len() - 8) } else { String::new() };
            why.push(format!("these references can't be told apart after the merge: {}{more} (give one of the objects another number and point its references at it by hand)", ambiguous.iter().take(8).cloned().collect::<Vec<_>>().join("; ")));
        }
        if !binary.is_empty() {
            why.push(format!("{} refer to moved numbers but aren't text files the fix can rewrite", binary.join(", ")));
        }
        return Err(refused(why.join("; ")));
    }
    // The subterrains' object files and terrain.json.
    let mut keys: std::collections::BTreeSet<(usize, Kind)> = renumber.keys().copied().collect();
    keys.extend(waygates.keys().copied());
    let none = BTreeMap::new();
    let mut after = files.clone();
    for (sub, kind) in keys {
        let path = subs[sub].object_path(kind);
        let bytes = files.get(&path).ok_or_else(|| Error::Format(format!("map/{path} is missing")))?;
        let new = objects::sub_rewritten(kind, &path, bytes, &layout.objects, renumber.get(&(sub, kind)).unwrap_or(&none), waygates.get(&(sub, kind)).unwrap_or(&none))?;
        after.insert(path.clone(), new.clone());
        plan.files.insert(format!("{}/{path}", crate::project::MAP_DIR), new);
    }
    // The numbers terrain.json keeps twice (the imported map had them so) follow the objects holding them: a listed
    // number stays listed while two objects still hold it, and its new number is listed when two moved objects took it.
    let mut held: BTreeMap<(Kind, u32), usize> = BTreeMap::new();
    let mut new_of: BTreeMap<(Kind, u32), std::collections::BTreeSet<u32>> = BTreeMap::new();
    for e in &entries {
        let n = new_number(e);
        *held.entry((e.kind, n.unwrap_or(e.number))).or_default() += 1;
        if let Some(n) = n {
            new_of.entry((e.kind, e.number)).or_default().insert(n);
        }
    }
    for (kind, listed) in layout.objects.twice.iter_mut() {
        let mut kept = std::collections::BTreeSet::new();
        for &n in listed.iter() {
            let candidates = std::iter::once(n).chain(new_of.get(&(*kind, n)).into_iter().flatten().copied());
            kept.extend(candidates.filter(|c| held.get(&(*kind, *c)).is_some_and(|h| *h >= 2)));
        }
        *listed = kept;
    }
    layout.objects.twice.retain(|_, listed| !listed.is_empty());
    layout.subterrains = subs;
    let json = layout.to_json()?;
    after.insert(tl::LAYOUT_FILE.to_string(), json.clone());
    plan.files.insert(format!("{}/{}", crate::project::MAP_DIR, tl::LAYOUT_FILE), json);
    // What it gives: no overlap may be left; numbers still found twice are said.
    let report = check_files(&after)?;
    if !report.overlaps.is_empty() {
        return Err(Error::Project(format!("re-assigning the id ranges left {} (a bug); nothing was changed", report.overlaps[0])));
    }
    plan.still_twice = report.duplicates.len();
    if crate::trigger_layout::script_mode_on_disk(&map_dir)? == Some(crate::trigger_layout::ScriptMode::Generated) {
        plan.notes.push("the generated map script (build/derived/) is made again from the triggers by the next save in W3Proj Studio (or `w3proj rebuild --only script`); `w3proj pack` refuses it until then".into());
    }
    Ok(plan)
}

/// Writes a plan's files (relative to the project) as they are; the paths written.
pub fn write_plan_files(project: &Path, files: &BTreeMap<String, Vec<u8>>) -> Result<Vec<String>> {
    let mut out = Vec::new();
    for (rel, bytes) in files {
        if crate::project::write_if_changed(&crate::paths::join_rel(project, rel), bytes)? {
            out.push(rel.clone());
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sub(name: &str, ranges: &[[u32; 2]]) -> Subterrain {
        Subterrain { name: name.into(), folder: name.into(), x: 0, y: 0, w: 1, h: 1, id_ranges: ranges.to_vec() }
    }

    #[test]
    fn blocks() {
        assert_eq!(block_of(10000), [10000, 19999]);
        assert_eq!(block_of(39999), [30000, 39999]);
        assert_eq!(block_of(5), [0, 9999]);
        assert_eq!(block_of(u32::MAX - 1), [4294960000, u32::MAX - 1], "never 4294967295");
    }

    /// A number above every range records its block for its subterrain; one inside a range, below the top, or
    /// unassigned records nothing; the result stays valid (no overlaps).
    #[test]
    fn new_numbers_record_their_block() {
        let mut subs = vec![sub("a", &[[10000, 19999]]), sub("b", &[[20000, 29999]])];
        record_new(&mut subs, [(15000, 0), (25000, 0), (5, 1), (0, 0), (u32::MAX, 1)]);
        assert_eq!(subs[0].id_ranges, [[10000, 19999]], "inside a range or below the top: nothing");
        assert_eq!(subs[1].id_ranges, [[20000, 29999]]);
        record_new(&mut subs, [(30000, 0), (30001, 1), (40007, 1)]);
        assert_eq!(subs[0].id_ranges, [[10000, 19999], [30000, 39999]], "a's range was full: the next block");
        assert_eq!(subs[1].id_ranges, [[20000, 29999], [40000, 49999]], "30001 is a's now; 40007 opens b's next block");
        // A hand-written top range ending inside a block: the new one starts after it.
        let mut subs = vec![sub("a", &[[10000, 12345]])];
        record_new(&mut subs, [(12346, 0)]);
        assert_eq!(subs[0].id_ranges, [[10000, 12345], [12346, 19999]]);
    }

    fn layout_files(subterrains: &str, units: &[(&str, &str)]) -> BTreeMap<String, Vec<u8>> {
        let json = format!(
            "{{\"format\":\"w3proj.terrain/1\",\"tileset\":\"L\",\"customTilesets\":1,\"ground\":[\"Ldrt\"],\"cliffs\":[],\"corners\":[4,2],\"offset\":[0,0],\"w3eVersion\":12,\"trailer\":\"\",\
             \"defaultCorner\":{{\"height\":0,\"water\":0,\"waterBits\":0,\"texture\":0,\"textureBits\":0,\"variation\":0,\"cliffVariation\":0,\"cliffTexture\":15,\"layer\":2,\"flags\":8}},\
             \"dooHeader\":{{\"doodadsVersion\":8,\"doodadsSubversion\":11,\"unitsVersion\":8,\"unitsSubversion\":11,\"skinIds\":true}},\"objects\":{{\"units\":{{\"magic\":\"W3do\"}}}},\"subterrains\":[{subterrains}]}}"
        );
        let mut files = BTreeMap::from([(tl::LAYOUT_FILE.to_string(), json.into_bytes())]);
        for (folder, list) in units {
            files.insert(format!("terrain/{folder}/units.json"), format!("{{\"units\":[{list}]}}").into_bytes());
        }
        files
    }

    fn unit(n: u32, x: f64) -> String {
        format!("{{\"id\":\"hfoo\",\"position\":[{x},10,0],\"editorId\":{n}}}")
    }

    #[test]
    fn check_lists_duplicates_overlaps_and_outside() {
        let subs = "{\"name\":\"w\",\"folder\":\"w\",\"x\":0,\"y\":0,\"w\":2,\"h\":2,\"idRange\":[10000,19999]},{\"name\":\"e\",\"folder\":\"e\",\"x\":2,\"y\":0,\"w\":2,\"h\":2,\"idRange\":[[20000,29999],[30000,39999]]}";
        let w = [unit(10000, 10.0), unit(3, 20.0), unit(0, 30.0), unit(0, 40.0)].join(",");
        let e = [unit(30000, 300.0), unit(10000, 310.0), unit(u32::MAX, 320.0), unit(u32::MAX, 330.0)].join(",");
        let r = check_files(&layout_files(subs, &[("w", &w), ("e", &e)])).unwrap();
        assert_eq!(r.duplicates, [Duplicate { kind: "units", number: 10000, files: vec!["map/terrain/w/units.json".into(), "map/terrain/e/units.json".into()], members: Vec::new() }]);
        assert!(r.overlaps.is_empty());
        assert_eq!(
            r.outside,
            [
                Outside { subterrain: "w".into(), kind: "units", count: 1, examples: vec![3] },
                Outside { subterrain: "e".into(), kind: "units", count: 1, examples: vec![10000] },
            ],
            "0 and 4294967295 aren't assignments: neither twice nor outside"
        );
        assert_eq!(r.numbers, 4);
        assert!(r.has_errors());
        assert!(r.lines()[0].contains("creation number 10000 (units) is in map/terrain/w/units.json and map/terrain/e/units.json"), "{:?}", r.lines());
        // Control: without the second 10000, no error; the moved-in number stays information.
        let e = [unit(30000, 300.0), unit(20001, 310.0)].join(",");
        let r = check_files(&layout_files(subs, &[("w", &w), ("e", &e)])).unwrap();
        assert!(!r.has_errors(), "{:?}", r.lines());
        // Overlapping ranges are listed (loading stops at them).
        let over = subs.replace("[30000,39999]", "[15000,39999]");
        let files = layout_files(&over, &[("w", &w), ("e", &e)]);
        assert!(Layout::parse(&files[tl::LAYOUT_FILE]).err().map(|e| e.to_string()).unwrap_or_default().contains("overlap"));
        let r = check_files(&files).unwrap();
        assert_eq!(r.overlaps.len(), 2, "with w's range and with e's own other one: {:?}", r.overlaps);
        assert!(r.has_errors() && r.lines().iter().any(|l| l.contains("the idRanges of \"w\" and \"e\" overlap")), "{:?}", r.lines());
        assert!(r.lines().iter().any(|l| l.contains("two idRanges of \"e\" overlap")), "{:?}", r.lines());
        // A file that can't be read is an error, not a report.
        let mut files = layout_files(subs, &[("w", &w), ("e", &e)]);
        files.insert("terrain/e/units.json".into(), b"{ broken".to_vec());
        assert!(check_files(&files).is_err());
    }

    /// The mini map as a flat project with the pattern of a real map that couldn't be split (wowr4.6: creation number
    /// 581 on three stacked LT04 doodads, the last an exact copy of the one before, the first differing).
    fn stacked_twins(tag: &str) -> (std::path::PathBuf, serde_json::Value) {
        let mini = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/mini-map/map");
        let root = std::env::temp_dir().join(format!("w3proj-fixids-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("map")).unwrap();
        std::fs::copy(mini.join("../w3proj.toml"), root.join("w3proj.toml")).unwrap();
        for e in std::fs::read_dir(&mini).unwrap() {
            let e = e.unwrap();
            if e.file_type().unwrap().is_file() {
                std::fs::copy(e.path(), root.join("map").join(e.file_name())).unwrap();
            }
        }
        let path = root.join("map").join("war3map.doo.json");
        let mut doo: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let list = doo["doodads"].as_array_mut().unwrap();
        let mut lt = list[1].clone();
        lt["id"] = "LT04".into();
        lt["skinId"] = "LT04".into();
        lt["position"] = serde_json::json!([96.0, 96.0, 0.0]);
        lt["editorId"] = 581.into();
        let mut other = lt.clone();
        other["variation"] = 3.into();
        list.extend([other, lt.clone(), lt]);
        std::fs::write(&path, serde_json::to_vec_pretty(&doo).unwrap()).unwrap();
        (root, doo)
    }

    /// Only these entries' creation numbers differ between two doodad files: every other value is the same.
    fn only_numbers_differ(a: &serde_json::Value, b: &serde_json::Value, changed: &[(usize, u64)]) {
        let (la, lb) = (a["doodads"].as_array().unwrap(), b["doodads"].as_array().unwrap());
        assert_eq!(la.len(), lb.len());
        for (i, (x, y)) in la.iter().zip(lb).enumerate() {
            match changed.iter().find(|c| c.0 == i) {
                Some(&(_, n)) => {
                    assert_eq!(y["editorId"].as_u64(), Some(n), "[{i}]");
                    let mut y = y.clone();
                    y["editorId"] = x["editorId"].clone();
                    assert_eq!(x, &y, "[{i}]: only its number changed");
                }
                None => assert_eq!(x, y, "[{i}]"),
            }
        }
        assert_eq!(a["specials"], b["specials"]);
    }

    /// A flat project's numbers found twice: the check lists every member (index, type, position, the exact copy) as
    /// errors, nothing is written without a fix chosen; Renumber gives
    /// the second and third the next numbers above the highest, changes nothing else, and the map splits and merges back.
    #[test]
    fn numbers_found_twice_in_a_flat_project_are_listed_and_renumbered() {
        let (root, before) = stacked_twins("renumber");
        let r = check(&root).unwrap();
        assert!(r.has_errors());
        assert_eq!(r.duplicates.len(), 1);
        let d = &r.duplicates[0];
        assert_eq!((d.kind, d.number), ("doodads", 581));
        let m: Vec<(usize, &str, Option<usize>)> = d.members.iter().map(|m| (m.index, m.id.as_str(), m.copy_of)).collect();
        assert_eq!(m, [(2, "LT04", None), (3, "LT04", None), (4, "LT04", Some(3))]);
        assert_eq!((d.members[0].x, d.members[0].y), (Some(96.0), Some(96.0)));
        assert!(r.lines().iter().any(|l| l.contains("map/war3map.doo.json [4] LT04 at (96, 96), an exact copy of [3]")), "{:?}", r.lines());
        // Without a fix chosen: the plan lists them, no files.
        let look = fix_plan(&root, None).unwrap();
        assert!(look.files.is_empty() && look.renumbered == 0 && look.groups[0].members.iter().all(|m| m.action == "keep"));
        let plan = fix_plan(&root, Some(FixMode::Renumber)).unwrap();
        assert_eq!((plan.renumbered, plan.deleted, plan.still_twice), (2, 0, 0));
        assert_eq!(plan.groups[0].members.iter().map(|m| (m.action, m.to)).collect::<Vec<_>>(), [("keep", None), ("renumber", Some(582)), ("renumber", Some(583))]);
        assert_eq!(plan.files.keys().collect::<Vec<_>>(), ["map/war3map.doo.json"]);
        assert_eq!(fix_write(&root, &plan).unwrap(), ["map/war3map.doo.json"]);
        let fixed: serde_json::Value = serde_json::from_slice(&std::fs::read(root.join("map/war3map.doo.json")).unwrap()).unwrap();
        only_numbers_differ(&before, &fixed, &[(3, 582), (4, 583)]);
        assert!(!check(&root).unwrap().has_errors());
        tl::split_project(&root, &[]).unwrap();
        tl::merge_project(&root).unwrap();
        let merged: serde_json::Value = serde_json::from_slice(&std::fs::read(root.join("map/war3map.doo.json")).unwrap()).unwrap();
        assert_eq!(merged, fixed, "split and merged back unchanged");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A flat project whose numbers are found twice splits as it is: terrain.json lists 581, the check tells it as
    /// information (no error), merging gives the flat file back byte for byte. Delete Copies keeps it listed (two still
    /// share it); Renumber takes it apart, and the list goes with it.
    #[test]
    fn numbers_found_twice_in_an_import_split_as_they_are() {
        let (root, _) = stacked_twins("kept");
        let flat = std::fs::read(root.join("map/war3map.doo.json")).unwrap();
        tl::split_project(&root, &[]).unwrap();
        let layout = || String::from_utf8(std::fs::read(root.join("map/terrain/terrain.json")).unwrap()).unwrap();
        assert!(layout().contains("\"importedTwice\": [581]"), "{}", layout());
        let r = check(&root).unwrap();
        assert!(!r.has_errors() && r.duplicates.is_empty(), "{:?}", r.lines());
        assert_eq!((r.kept.len(), r.kept[0].number, r.kept[0].members.len()), (1, 581, 3));
        assert!(r.lines().iter().any(|l| l.starts_with("info: creation number 581 (doodads) is 3 times in map/terrain/main/doodads.json")), "{:?}", r.lines());
        assert!(r.lines().iter().any(|l| l.contains("map/terrain/main/doodads.json [4] LT04 at (96, 96), an exact copy of [3]")), "{:?}", r.lines());
        // Merged: the same flat file (the fixture's lacks only the final line break).
        let mut files = tl::read_layout_files(&root.join("map")).unwrap();
        tl::flatten(&mut files).unwrap();
        assert!(files["war3map.doo.json"] == [&flat[..], b"\n"].concat(), "{}", String::from_utf8_lossy(&files["war3map.doo.json"]));
        // Delete Copies: [3] stays sharing 581 with [2], so 581 stays listed.
        fix_write(&root, &fix_plan(&root, Some(FixMode::DeleteCopies)).unwrap()).unwrap();
        assert!(layout().contains("\"importedTwice\": [581]"), "{}", layout());
        assert_eq!(check(&root).unwrap().kept[0].members.len(), 2);
        // Renumber: no number twice is left, nor listed.
        let plan = fix_plan(&root, Some(FixMode::Renumber)).unwrap();
        assert!(plan.files.contains_key("map/terrain/terrain.json"), "{:?}", plan.files.keys());
        fix_write(&root, &plan).unwrap();
        assert!(!layout().contains("importedTwice"), "{}", layout());
        let r = check(&root).unwrap();
        assert!(!r.has_errors() && r.kept.is_empty(), "{:?}", r.lines());
        let _ = std::fs::remove_dir_all(&root);
    }

    /// Delete Copies removes only the exact copy; the member that differs stays, still sharing the number; a Renumber
    /// after it fixes the rest. A split project: renumbered within its subterrain's range, then above every range
    /// (recorded in terrain.json) once that is full.
    #[test]
    fn delete_copies_leaves_members_that_differ_and_split_projects_renumber_in_their_ranges() {
        let (root, before) = stacked_twins("delete");
        let plan = fix_plan(&root, Some(FixMode::DeleteCopies)).unwrap();
        assert_eq!((plan.renumbered, plan.deleted, plan.still_twice), (0, 1, 2));
        assert_eq!(plan.groups[0].members.iter().map(|m| m.action).collect::<Vec<_>>(), ["keep", "stays", "delete"]);
        fix_write(&root, &plan).unwrap();
        let after: serde_json::Value = serde_json::from_slice(&std::fs::read(root.join("map/war3map.doo.json")).unwrap()).unwrap();
        let mut expected = before.clone();
        expected["doodads"].as_array_mut().unwrap().remove(4);
        assert_eq!(after, expected, "only the copy went");
        assert_eq!(check(&root).unwrap().duplicates[0].members.len(), 2, "[2] and [3] still share 581");
        fix_write(&root, &fix_plan(&root, Some(FixMode::Renumber)).unwrap()).unwrap();
        tl::split_project(&root, &[]).unwrap();
        let _ = std::fs::remove_dir_all(&root);

        // A split project whose two LT04 share a number (put in by hand, as a merge of two branches would).
        let (root, _) = stacked_twins("split");
        fix_write(&root, &fix_plan(&root, Some(FixMode::DeleteCopies)).unwrap()).unwrap();
        let path = root.join("map/war3map.doo.json");
        let mut doo: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        doo["doodads"][3]["editorId"] = 582.into();
        std::fs::write(&path, serde_json::to_vec_pretty(&doo).unwrap()).unwrap();
        tl::split_project(&root, &[]).unwrap();
        let sub = root.join("map/terrain/main/doodads.json");
        let text = String::from_utf8(std::fs::read(&sub).unwrap()).unwrap().replace("\"editorId\": 582", "\"editorId\": 581");
        std::fs::write(&sub, text).unwrap();
        let r = check(&root).unwrap();
        assert_eq!(r.duplicates.len(), 1);
        assert_eq!(r.duplicates[0].members.len(), 2);
        assert!(r.duplicates[0].members.iter().all(|m| m.file == "map/terrain/main/doodads.json"), "{:?}", r.duplicates);
        let plan = fix_plan(&root, Some(FixMode::Renumber)).unwrap();
        assert_eq!(plan.groups[0].members[1].to, Some(10000), "the lowest free number of main's range [10000, 19999]");
        fix_write(&root, &plan).unwrap();
        assert!(!check(&root).unwrap().has_errors());
        tl::merge_project(&root).unwrap();
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The generated globals a script names placed objects by: prefix, type, number of at least four digits, a whole
    /// word; anything else that only looks alike isn't one.
    #[test]
    fn generated_globals_are_found_as_whole_words() {
        let text = b"gg_unit_hfoo_0012 (gg_item_ratc_10000) gg_dest_LTlt_0118;xgg_unit_hfoo_0012 gg_unit_hfoo_012 gg_unit_hfoo_0012a gg_rct_Gate_0001 gg_unit_hfo_0001 gg_unit_h_o0_0007 gg_unit_hfoo_99999999999 gg_unit_hfoo_";
        let found: Vec<(&str, String, u32)> = globals(text).iter().map(|g| (g.prefix, String::from_utf8_lossy(g.id).into_owned(), g.number)).collect();
        assert_eq!(found, [("unit", "hfoo".into(), 12), ("item", "ratc".into(), 10000), ("dest", "LTlt".into(), 118), ("unit", "h_o0".into(), 7)]);
        assert!(globals(b"").is_empty() && globals(b"gg_").is_empty() && globals(b"gg_unit_hfoo_0").is_empty());
        assert_eq!(joined_ranges(&[[30000, 39999], [10000, 19999], [35000, 44999]]), [[10000, 19999], [30000, 44999]]);
    }

    /// The mini map split in two (w: x -128..128, e: 128..512) with an overlap made by hand, as a merge leaves it.
    fn overlapping(tag: &str, w_ranges: &str, e_ranges: &str) -> std::path::PathBuf {
        let (root, _) = stacked_twins(tag);
        fix_write(&root, &fix_plan(&root, Some(FixMode::Renumber)).unwrap()).unwrap();
        tl::split_project(&root, &["w:0,0,2,3".parse().unwrap(), "e:2,0,3,3".parse().unwrap()]).unwrap();
        let path = root.join("map/terrain/terrain.json");
        let text = std::fs::read_to_string(&path).unwrap().replace("\"idRange\": [10000, 19999]", &format!("\"idRange\": {w_ranges}")).replace("\"idRange\": [20000, 29999]", &format!("\"idRange\": {e_ranges}"));
        std::fs::write(&path, text).unwrap();
        root
    }

    fn add_unit(root: &Path, sub: &str, id: &str, x: f64, n: u32) {
        let path = root.join("map/terrain").join(sub).join("units.json");
        let mut doc: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        doc["units"].as_array_mut().unwrap().push(serde_json::json!({"id": id, "variation": 0, "position": [x, 0.0, 0.0], "angle": 0.0, "scale": [1.0, 1.0, 1.0], "skinId": id, "flags": 2, "player": 0, "unknown1": 0, "unknown2": 0, "hp": -1, "mana": -1, "itemTable": -1, "itemSets": [], "gold": 0, "targetAcquisition": -1.0, "level": 1, "strength": 0, "agility": 0, "intelligence": 0, "inventory": [], "abilities": [], "randomType": 0, "randomLevel": "010000", "randomClass": 0, "color": -1, "waygate": -1, "editorId": n}));
        std::fs::write(&path, serde_json::to_vec_pretty(&doc).unwrap()).unwrap();
    }

    /// Re-assigning overlapping ranges: a GUI trigger's parameter follows; the fresh range skips a block holding a
    /// number in use; two overlapping ranges of one subterrain become one with nothing renumbered; a file that isn't
    /// text naming a moved number, and subterrains closed, refuse it with nothing written. Controls: without an overlap
    /// the plan is empty, and the list of numbers found twice (Check Terrain IDs) still works with ranges overlapping.
    #[test]
    fn overlapping_ranges_move_and_references_follow() {
        let root = overlapping("ranges-gui", "[[10000, 19999], [30000, 39999]]", "[[20000, 29999], [30000, 39999]]");
        add_unit(&root, "w", "hfoo", -100.0, 30000);
        add_unit(&root, "e", "hpea", 300.0, 30000);
        // A number in use above every range (typed by hand): the fresh range skips its block.
        add_unit(&root, "e", "hkni", 310.0, 40005);
        // A GUI trigger whose action names the peasant (a parameter of type 1, a global), as the trigger editor writes it.
        let gui = root.join("map/triggers/Gate.gui.json");
        std::fs::create_dir_all(gui.parent().unwrap()).unwrap();
        let text = "{\n  \"type\": 8,\n  \"name\": \"Gate\",\n  \"ecas\": [\n    {\"kind\":2,\"name\":\"KillUnit\",\"enabled\":true,\"params\":[{\"type\":1,\"value\":\"gg_unit_hpea_30000\"}],\"children\":[]}\n  ]\n}\n";
        std::fs::write(&gui, text).unwrap();
        assert!(fix_plan(&root, None).unwrap().groups.len() == 1, "numbers found twice are still listed with ranges overlapping");
        assert!(fix_plan(&root, Some(FixMode::Renumber)).unwrap_err().to_string().contains("re-assign them first"));
        let plan = ranges_plan(&root).unwrap();
        assert_eq!(plan.moves, [RangeMove { subterrain: "e".into(), from: [30000, 39999], to: [50000, 59999], overlapped: "w".into() }]);
        assert_eq!(plan.renumbered.iter().map(|r| (r.id.as_str(), r.from, r.to)).collect::<Vec<_>>(), [("hpea", 30000, 50000)]);
        write_plan_files(&root, &plan.files).unwrap();
        assert_eq!(std::fs::read_to_string(&gui).unwrap(), text.replace("gg_unit_hpea_30000", "gg_unit_hpea_50000"));
        let r = check(&root).unwrap();
        assert!(!r.has_errors(), "{:?}", r.lines());
        assert!(ranges_plan(&root).unwrap().files.is_empty());
        let _ = std::fs::remove_dir_all(&root);

        // Two overlapping ranges of one subterrain: joined, nothing renumbered.
        let root = overlapping("ranges-join", "[[10000, 19999], [15000, 24999]]", "[30000, 39999]");
        let plan = ranges_plan(&root).unwrap();
        assert_eq!(plan.joined, [("w".to_string(), vec![[10000, 24999]])]);
        assert!(plan.moves.is_empty() && plan.renumbered.is_empty());
        assert_eq!(plan.files.keys().collect::<Vec<_>>(), ["map/terrain/terrain.json"]);
        let _ = std::fs::remove_dir_all(&root);

        // The numbers an imported map held twice (581 on three doodads of the moved subterrain, wowr4.6's pattern)
        // stay listed under their new number, so the project still checks clean and merges.
        let (root, _) = stacked_twins("ranges-twice");
        tl::split_project(&root, &["e:2,0,3,3".parse().unwrap(), "w:0,0,2,3".parse().unwrap()]).unwrap();
        let path = root.join("map/terrain/terrain.json");
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("\"importedTwice\": [581]"), "{text}");
        std::fs::write(&path, text.replace("\"idRange\": [10000, 19999]", "\"idRange\": [[0, 9999], [10000, 19999]]").replace("\"idRange\": [20000, 29999]", "\"idRange\": [[0, 9999], [20000, 29999]]")).unwrap();
        let plan = ranges_plan(&root).unwrap();
        assert_eq!(plan.moves.iter().map(|m| (m.subterrain.as_str(), m.to)).collect::<Vec<_>>(), [("w", [30000, 39999])]);
        write_plan_files(&root, &plan.files).unwrap();
        assert!(std::fs::read_to_string(&path).unwrap().contains("\"importedTwice\": [30581]"));
        let r = check(&root).unwrap();
        assert!(!r.has_errors() && r.kept.len() == 1 && r.kept[0].number == 30581, "{:?}", r.lines());
        tl::merge_project(&root).unwrap();
        let _ = std::fs::remove_dir_all(&root);

        // A raw trigger file naming a moved number: refused, nothing written.
        let root = overlapping("ranges-raw", "[[10000, 19999], [30000, 39999]]", "[[20000, 29999], [30000, 39999]]");
        add_unit(&root, "e", "hpea", 300.0, 30000);
        std::fs::write(root.join("map/war3map.wtg"), b"WTG!\0gg_unit_hpea_30000\0").unwrap();
        let before = std::fs::read(root.join("map/terrain/terrain.json")).unwrap();
        let e = ranges_plan(&root).unwrap_err().to_string();
        assert!(e.contains("refused") && e.contains("map/war3map.wtg refer to moved numbers but aren't text files"), "{e}");
        // Control: the same file naming another number doesn't stop it.
        std::fs::write(root.join("map/war3map.wtg"), b"WTG!\0gg_unit_hpea_30001\0").unwrap();
        assert_eq!(ranges_plan(&root).unwrap().moves.len(), 1);
        // Subterrains closed: refused.
        std::fs::create_dir_all(root.join("build")).unwrap();
        std::fs::write(root.join("build/open-subterrains.json"), crate::terrain_open::to_json(&["w".to_string()])).unwrap();
        assert!(ranges_plan(&root).unwrap_err().to_string().contains("some subterrains are closed"));
        assert_eq!(std::fs::read(root.join("map/terrain/terrain.json")).unwrap(), before);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The allocator: the subterrain's range first, then above every range, recording its block; a flat map above the
    /// highest number; never 0 or 4294967295.
    #[test]
    fn renumbering_takes_free_numbers() {
        let mut subs = vec![sub("a", &[[10, 11]]), sub("b", &[[20000, 29999]])];
        let used: std::collections::HashSet<u32> = [10, 11, 30000].into();
        assert_eq!(next_in_subterrain(&mut subs, 1, &used).unwrap(), 20000);
        assert_eq!(next_in_subterrain(&mut subs, 0, &used).unwrap(), 30001, "a is full: above every range");
        assert_eq!(subs[0].id_ranges, [[10, 11], [30000, 39999]]);
        assert_eq!(next_above(Kind::Doodads, &[5, u32::MAX, 0].into()).unwrap(), 6);
        assert_eq!(next_above(Kind::Units, &std::collections::HashSet::new()).unwrap(), 1);
        assert!(next_above(Kind::Units, &[u32::MAX - 1].into()).is_err());
    }
}
