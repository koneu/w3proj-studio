//! The git merge driver for unpacked maps (`w3proj merge-file %O %A %B %P`, set up by `w3proj git-setup` and Studio's
//! Project: Set Up Git Merge): a project's data files merged by entry, not by text line.
//!
//! - **Object data** (`map/objects/<kind>/<table>/<id>.json`): per half (`data`, `skin`) and per change (field and
//!   level); `objects.json` per kind; the `order.txt` lists as order lists (below).
//! - **Placed doodads, units and regions** (`map/terrain/<subterrain>/{doodads,units,regions}.json`): per placed object
//!   by its creation number (`editorId`; a version-13 doodad's `trailer[0]`; a region's `index`), field by field. The
//!   objects without a number of their own (0 and 4294967295, the special doodads, numbers a file holds twice) are
//!   merged as one group. `terrain.json` per field, its subterrains by name.
//! - **Strings** (`map/war3map.wts`): per string number, each string's piece of the file kept as it is.
//! - **Triggers** (`map/triggers/`): each trigger is a file of its own; within one, per field, its events, conditions
//!   and actions as ordered lists, per ECA, nested ones in their blocks (`ecas`); a custom script's text is git's;
//!   `variables.json` per variable (by name); `triggers.json`, `_category.json` and comments per field.
//! - **The rest**: cameras (`war3map.w3c.json`) and sounds (`war3map.w3s.json`) per entry by name, map info
//!   (`war3map.w3i.json`) per field, its players by number; a campaign's info (`war3campaign.w3f.json`) per field.
//! - **Campaigns**: the campaign's own files (its `map/`: info, object data, `war3campaign.wts`) and each chapter map's
//!   (`maps/<chapter>/map/…`) as a map's; a chapter's new numbers come from that chapter, its references follow in it.
//! - **Order lists** (`order.txt`, the order of a list of entries): what one side added goes after the entry it
//!   follows on that side; the order of the side that changed it; both sides changing it differently is a conflict.
//!
//! Both sides adding a placed object or a string under the same number, with different contents, isn't a conflict:
//! the merged branch's one gets a free number (a placed object in its subterrain's id range), and what refers to it
//! (`gg_unit_hfoo_0012` in triggers and scripts, `TRIGSTR_12` in object data, map info and triggers, a waygate's region
//! number) follows when the references are updated (`backend::mergedriver`, after the merge: only then can the files
//! the merged branch changed be told). Both sides adding the same custom object, trigger or folder file with different
//! contents is a conflict on the whole file.
//!
//! A conflict (both sides changed one entry differently, one deleted what the other changed) keeps ours' entry, so the
//! file stays valid and readable; the driver exits as git expects for a conflict, and the open conflicts go per entry
//! to `build/merge-conflicts.json` (`side`), which Studio lists and settles as ours or theirs. Anything the driver
//! can't read (an unknown file, a side that isn't valid, a merged file that wouldn't be) is git's own text merge.
//!
//! Fields the driver doesn't know are merged as any other: nothing of an entry is dropped.

mod ecas;
mod engine;
pub mod side;
#[cfg(test)]
mod tests;

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use engine::{field3, order3, present3, value3, Ctx, Field, List, Renumber};

/// Which side a conflict is settled with.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Choice {
    /// The current branch's (git's "ours", `%A`).
    Ours,
    /// The merged branch's (git's "theirs", `%B`).
    Theirs,
}

/// One conflict: an entry both sides changed differently, or one deleted what the other changed.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Conflict {
    /// Where it is in the file, stable across runs of the same merge ("units/10003/position").
    pub id: String,
    /// What it is, for people ("unit hfoo 10003: position").
    pub label: String,
    pub reason: String,
    /// Each side's value, short.
    pub ours: String,
    pub theirs: String,
}

/// What a renumbered entry is, for its references.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RefKind {
    /// A placed unit or item (`gg_unit_…`, `gg_item_…`).
    Unit,
    /// A placed doodad or destructable (`gg_dest_…`).
    Doodad,
    /// A region (a unit's `waygate`).
    Region,
    /// A string (`TRIGSTR_…`).
    String,
}

/// An entry the merged branch added under a number this side added too: it got another number.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Renumbered {
    /// The entry's place in the file under its old number ("units/10003").
    pub id: String,
    pub kind: RefKind,
    /// A placed object's type (`hfoo`), as its references name it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub type_id: Option<String>,
    pub from: u64,
    pub to: u64,
}

impl Renumbered {
    /// What the entry is, for people.
    pub fn label(&self) -> String {
        match self.kind {
            RefKind::String => format!("string {} → {}", self.from, self.to),
            RefKind::Region => format!("region {} → {}", self.from, self.to),
            k => format!("{} {} {} → {}", if k == RefKind::Unit { "unit" } else { "doodad" }, self.type_id.as_deref().unwrap_or("?"), self.from, self.to),
        }
    }
}

/// The kinds of file the driver merges by entry.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FileKind {
    ObjectFile,
    ObjectRoot,
    OrderList,
    Placed(crate::terrain_objects::Kind),
    TerrainRoot,
    Cameras,
    Sounds,
    MapInfo,
    CampaignInfo,
    Strings,
    TriggerRoot,
    Variables,
    Category,
    Comment,
    Gui,
}

impl FileKind {
    /// Kinds whose file is one entry: both sides adding it differently is a conflict on the whole file.
    fn single(self) -> bool {
        matches!(self, FileKind::ObjectFile | FileKind::Gui | FileKind::Category | FileKind::Comment)
    }
}

/// A path (relative to the repository or a project, `/`-separated) as the folder holding the project's `map/` (with a
/// trailing `/`, empty at the top) and the path below `map/`: the last `map/` after which the rest is a file the driver
/// knows. None for any other path.
pub fn split_map_path(path: &str) -> Option<(String, String, FileKind)> {
    let parts: Vec<&str> = path.split('/').collect();
    for i in (0..parts.len()).rev() {
        if parts[i] != crate::project::MAP_DIR {
            continue;
        }
        let rest = parts[i + 1..].join("/");
        if let Some(kind) = kind_of(&rest) {
            let head = parts[..i].iter().map(|p| format!("{p}/")).collect::<String>();
            return Some((head, rest, kind));
        }
    }
    None
}

/// The kind of a file by its path below `map/`.
pub fn kind_of(rel: &str) -> Option<FileKind> {
    use crate::terrain_objects::Kind as P;
    let parts: Vec<&str> = rel.split('/').collect();
    let name = *parts.last()?;
    match parts.as_slice() {
        ["objects", "objects.json"] => Some(FileKind::ObjectRoot),
        ["objects", kind, table, _] if crate::object_layout::KINDS.iter().any(|k| k.folder == *kind) && crate::object_layout::TABLES.contains(table) => {
            if name == crate::object_layout::ORDER {
                Some(FileKind::OrderList)
            } else if name.len() > 5 && name.ends_with(".json") {
                Some(FileKind::ObjectFile)
            } else {
                None
            }
        }
        ["terrain", "terrain.json"] => Some(FileKind::TerrainRoot),
        ["terrain", sub, file] if !sub.is_empty() && *sub != "terrain.json" => match *file {
            "units.json" => Some(FileKind::Placed(P::Units)),
            "doodads.json" => Some(FileKind::Placed(P::Doodads)),
            "regions.json" => Some(FileKind::Placed(P::Regions)),
            _ => None,
        },
        ["war3map.w3c.json"] => Some(FileKind::Cameras),
        ["war3map.w3s.json"] => Some(FileKind::Sounds),
        ["war3map.w3i.json"] => Some(FileKind::MapInfo),
        ["war3campaign.w3f.json"] => Some(FileKind::CampaignInfo),
        ["war3map.wts"] | ["war3campaign.wts"] => Some(FileKind::Strings),
        ["triggers", "triggers.json"] => Some(FileKind::TriggerRoot),
        ["triggers", ..] if parts.len() >= 2 => match name {
            "order.txt" => Some(FileKind::OrderList),
            "variables.json" => Some(FileKind::Variables),
            "_category.json" if parts.len() >= 3 => Some(FileKind::Category),
            n if n.ends_with(".comment.json") => Some(FileKind::Comment),
            n if n.ends_with(".gui.json") => Some(FileKind::Gui),
            _ => None,
        },
        _ => None,
    }
}

/// Where new numbers come from: those a former run of the same merge gave (`assigned`, by entry id), else `alloc`
/// (the kind, the numbers in use in the three versions): None when there is none free (the entry is a conflict then).
pub struct Numbers<'a> {
    pub assigned: &'a BTreeMap<String, u64>,
    pub alloc: &'a mut dyn FnMut(RefKind, &BTreeSet<u64>) -> Option<u64>,
}

/// A merged file: its bytes (always a valid file of its kind), the conflicts settled by choice or as ours, and the
/// entries renumbered.
#[derive(Debug)]
pub struct Merged {
    pub bytes: Vec<u8>,
    pub conflicts: Vec<Conflict>,
    pub renumbered: Vec<Renumbered>,
}

/// The id of the conflict on a whole file (both sides added it differently, or the merge wouldn't be valid).
pub const WHOLE: &str = "file";

/// Merges a file of the project (`path`: below `map/` or with it, any folder before it) by entry: base (empty: the
/// file is new on both sides), ours, theirs. `choices`: how conflicts are settled (by id; ours where none is given).
/// None when the driver doesn't merge such a file or a side can't be read: git's text merge does it then.
pub fn merge(path: &str, base: &[u8], ours: &[u8], theirs: &[u8], choices: &BTreeMap<String, Choice>, numbers: &mut Numbers) -> Option<Merged> {
    let (_, rel, kind) = split_map_path(path).or_else(|| kind_of(path).map(|k| (String::new(), path.to_string(), k)))?;
    let done = |b: &[u8]| Some(Merged { bytes: b.to_vec(), conflicts: Vec::new(), renumbered: Vec::new() });
    // What git's own trivial merge does.
    if ours == theirs || base == theirs {
        return done(ours);
    }
    if base == ours {
        return done(theirs);
    }
    let whole_file = |reason: &str| {
        let ctx_choice = choices.get(WHOLE).copied().unwrap_or(Choice::Ours);
        let text = |b: &[u8]| engine::cut(&String::from_utf8_lossy(b));
        Some(Merged {
            bytes: if ctx_choice == Choice::Theirs { theirs.to_vec() } else { ours.to_vec() },
            conflicts: vec![Conflict { id: WHOLE.into(), label: "the whole file".into(), reason: reason.into(), ours: text(ours), theirs: text(theirs) }],
            renumbered: Vec::new(),
        })
    };
    if base.is_empty() && kind.single() {
        return whole_file("both sides added this file, differently");
    }
    let mut ctx = Ctx { choices, conflicts: Vec::new() };
    let mut renum = Renumberer { kind, numbers, used: BTreeSet::new(), out: Vec::new() };
    let bytes = match kind {
        FileKind::OrderList => order_list(&mut ctx, base, ours, theirs)?,
        FileKind::Strings => strings(&mut ctx, base, ours, theirs, &mut renum)?,
        FileKind::Variables => variables(&mut ctx, base, ours, theirs)?,
        _ => {
            let read = |b: &[u8]| -> Option<Option<Value>> {
                if b.is_empty() {
                    return Some(None);
                }
                crate::json::strict_json(b).ok().filter(Value::is_object).map(Some)
            };
            let (b, o, t) = (read(base)?, read(ours)?, read(theirs)?);
            let (o, t) = (o?, t?);
            renum.used = numbers_in(kind, [b.as_ref(), Some(&o), Some(&t)]);
            let rule = top_rule(kind);
            // A trigger's conflicts say which trigger ("trigger Foo: enabled", "trigger Foo, action 3").
            let label = match kind {
                FileKind::Gui => format!("trigger {}", o.get("name").and_then(Value::as_str).unwrap_or("?")),
                _ => String::new(),
            };
            let valid_before = kind != FileKind::Gui || ecas_valid(&o) && ecas_valid(&t);
            let mut merged = field3(&mut ctx, rule, "", &label, b.as_ref(), Some(&o), Some(&t), &mut renum).unwrap_or(o);
            if let FileKind::Placed(k) = kind {
                sort_placed(k, &mut merged);
            }
            if valid_before && kind == FileKind::Gui && !ecas_valid(&merged) {
                return whole_file("the two merged by entry wouldn't be a valid trigger");
            }
            match write_json(kind, &rel, &merged) {
                Ok(bytes) => bytes,
                Err(e) => return whole_file(&format!("the two merged by entry wouldn't be a valid file ({e})")),
            }
        }
    };
    Some(Merged { bytes, conflicts: ctx.conflicts, renumbered: renum.out })
}

// ---- the rules per kind ----

fn whole(_: &str) -> Field {
    Field::Whole
}

fn fields(_: &str) -> Field {
    Field::Fields(whole)
}

fn text_of(v: &Value, k: &str) -> String {
    match v.get(k) {
        Some(Value::String(s)) => s.clone(),
        Some(v) => v.to_string(),
        None => "?".into(),
    }
}

/// An object file's change: its field and level.
fn mod_key(v: &Value) -> Option<String> {
    let field = v.get("field")?.as_str()?;
    Some(match v.get("level") {
        Some(l) => format!("{field}@{l}"),
        None => field.to_string(),
    })
}

fn mod_label(v: &Value) -> String {
    match v.get("level") {
        Some(l) => format!("field {} level {l}", text_of(v, "field")),
        None => format!("field {}", text_of(v, "field")),
    }
}

/// An object's changes: one change (a field at a level) is one entry.
static MODS: List = List { key: mod_key, label: mod_label, entry: Field::Whole, ordered: true };

fn half(k: &str) -> Field {
    if k == "mods" { Field::List(&MODS) } else { Field::Whole }
}

fn object_file(k: &str) -> Field {
    if crate::object_layout::HALVES.contains(&k) { Field::Fields(half) } else { Field::Whole }
}

fn object_root(k: &str) -> Field {
    if k == "files" { Field::Fields(fields) } else { Field::Whole }
}

fn name_key(v: &Value) -> Option<String> {
    v.get("name").and_then(Value::as_str).map(str::to_string)
}

static SUBTERRAINS: List = List { key: name_key, label: |v| format!("subterrain {}", text_of(v, "name")), entry: Field::Fields(whole), ordered: true };

fn terrain_root(k: &str) -> Field {
    match k {
        "subterrains" => Field::List(&SUBTERRAINS),
        "objects" => Field::Fields(fields),
        _ => Field::Fields(whole),
    }
}

/// A placed object's creation number and the field holding it: `editorId`; a version-13 doodad's `trailer[0]` (its
/// `editorId` 4294967295); a region's `index`. None for objects without one of their own (0, 4294967295).
fn placed_number(kind: crate::terrain_objects::Kind, v: &Value) -> Option<(u64, &'static str)> {
    use crate::terrain_objects::Kind as P;
    if kind == P::Regions {
        return v.get("index").and_then(Value::as_u64).filter(|n| *n <= u32::MAX as u64).map(|n| (n, "index"));
    }
    let real = |n: u64| n != 0 && n < u32::MAX as u64;
    match v.get("editorId").and_then(Value::as_u64) {
        Some(n) if real(n) => Some((n, "editorId")),
        Some(n) if n == u32::MAX as u64 => v.get("trailer").and_then(|t| t.get(0)).and_then(Value::as_u64).filter(|n| real(*n)).map(|n| (n, "trailer")),
        _ => None,
    }
}

/// The creation numbers a subterrain's file of `kind` uses (those its objects have of their own); None when it can't
/// be read.
pub fn placed_numbers(kind: crate::terrain_objects::Kind, bytes: &[u8]) -> Option<Vec<u64>> {
    let doc = crate::json::strict_json(bytes).ok()?;
    Some(doc.get(kind.name())?.as_array()?.iter().filter_map(|v| placed_number(kind, v).map(|(n, _)| n)).collect())
}

/// The number a placed object is sorted by in its file (as `terrain_objects` sorts them): its creation number, or its
/// `editorId` as it is.
fn placed_sort(kind: crate::terrain_objects::Kind, v: &Value) -> u64 {
    placed_number(kind, v).map(|(n, _)| n).or_else(|| v.get(if kind == crate::terrain_objects::Kind::Regions { "index" } else { "editorId" }).and_then(Value::as_u64)).unwrap_or(u64::MAX)
}

fn unit_key(v: &Value) -> Option<String> {
    placed_number(crate::terrain_objects::Kind::Units, v).map(|(n, _)| n.to_string())
}
fn doodad_key(v: &Value) -> Option<String> {
    placed_number(crate::terrain_objects::Kind::Doodads, v).map(|(n, _)| n.to_string())
}
fn region_key(v: &Value) -> Option<String> {
    placed_number(crate::terrain_objects::Kind::Regions, v).map(|(n, _)| n.to_string())
}
fn no_key(_: &Value) -> Option<String> {
    None
}

static UNITS: List = List { key: unit_key, label: |v| format!("unit {} {}", text_of(v, "id"), text_of(v, "editorId")), entry: Field::Fields(whole), ordered: false };
static DOODADS: List = List {
    key: doodad_key,
    label: |v| format!("doodad {} {}", text_of(v, "id"), placed_number(crate::terrain_objects::Kind::Doodads, v).map_or("?".into(), |(n, _)| n.to_string())),
    entry: Field::Fields(whole),
    ordered: false,
};
static REGIONS: List = List { key: region_key, label: |v| format!("region {} ({})", text_of(v, "index"), text_of(v, "name")), entry: Field::Fields(whole), ordered: false };
static SPECIALS: List = List { key: no_key, label: |v| format!("special doodad {}", text_of(v, "id")), entry: Field::Whole, ordered: false };

fn placed_units(k: &str) -> Field {
    if k == "units" { Field::List(&UNITS) } else { Field::Whole }
}
fn placed_doodads(k: &str) -> Field {
    match k {
        "doodads" => Field::List(&DOODADS),
        "specials" => Field::List(&SPECIALS),
        _ => Field::Whole,
    }
}
fn placed_regions(k: &str) -> Field {
    if k == "regions" { Field::List(&REGIONS) } else { Field::Whole }
}

static CAMERAS: List = List { key: name_key, label: |v| format!("camera {}", text_of(v, "name")), entry: Field::Fields(whole), ordered: true };
static SOUNDS: List = List { key: name_key, label: |v| format!("sound {}", text_of(v, "name")), entry: Field::Fields(whole), ordered: true };
static PLAYERS: List = List {
    key: |v| v.get("id").and_then(Value::as_u64).map(|n| n.to_string()),
    label: |v| format!("player {}", text_of(v, "id")),
    entry: Field::Fields(fields),
    ordered: true,
};

fn cameras(k: &str) -> Field {
    if k == "cameras" { Field::List(&CAMERAS) } else { Field::Whole }
}
fn sounds(k: &str) -> Field {
    if k == "sounds" { Field::List(&SOUNDS) } else { Field::Whole }
}
fn map_info(k: &str) -> Field {
    if k == "players" { Field::List(&PLAYERS) } else { Field::Fields(fields) }
}

/// A GUI trigger: its fields one by one, its ECAs as lists (`ecas`).
fn gui(k: &str) -> Field {
    if k == "ecas" { Field::Ecas } else { Field::Whole }
}

/// Whether a GUI trigger's ECAs are as the project reads them (none: as well).
fn ecas_valid(trigger: &Value) -> bool {
    trigger.get("ecas").is_none_or(|e| serde_json::from_value::<Vec<crate::wtg::Eca>>(e.clone()).is_ok())
}

fn top_rule(kind: FileKind) -> Field {
    use crate::terrain_objects::Kind as P;
    match kind {
        FileKind::ObjectFile => Field::Fields(object_file),
        FileKind::ObjectRoot => Field::Fields(object_root),
        FileKind::TerrainRoot => Field::Fields(terrain_root),
        FileKind::Placed(P::Units) => Field::Fields(placed_units),
        FileKind::Placed(P::Doodads) => Field::Fields(placed_doodads),
        FileKind::Placed(P::Regions) => Field::Fields(placed_regions),
        FileKind::Cameras => Field::Fields(cameras),
        FileKind::Sounds => Field::Fields(sounds),
        FileKind::MapInfo => Field::Fields(map_info),
        // Campaign info: per field; its chapters and map order (lists without an identity of their own) as a whole.
        FileKind::CampaignInfo => Field::Fields(whole),
        // triggers.json: its root, counts and lists of ids field by field.
        FileKind::TriggerRoot => Field::Fields(fields),
        FileKind::Gui => Field::Fields(gui),
        FileKind::Category | FileKind::Comment => Field::Fields(whole),
        FileKind::OrderList | FileKind::Strings | FileKind::Variables => Field::Whole,
    }
}

/// The placed objects of a subterrain's file in the order `terrain_objects` writes them: by creation number (alike
/// numbers keep their place).
fn sort_placed(kind: crate::terrain_objects::Kind, doc: &mut Value) {
    if let Some(list) = doc.get_mut(kind.name()).and_then(Value::as_array_mut) {
        list.sort_by_key(|v| placed_sort(kind, v));
    }
}

/// The numbers the placed objects or strings of three versions use.
fn numbers_in(kind: FileKind, docs: [Option<&Value>; 3]) -> BTreeSet<u64> {
    let FileKind::Placed(k) = kind else { return BTreeSet::new() };
    docs.into_iter()
        .flatten()
        .filter_map(|d| d.get(k.name()).and_then(Value::as_array))
        .flatten()
        .filter_map(|v| placed_number(k, v).map(|(n, _)| n).or_else(|| v.get("editorId").and_then(Value::as_u64)))
        .collect()
}

/// A merged JSON file written as its kind's writer writes it, and read back as the project reads it.
fn write_json(kind: FileKind, rel: &str, v: &Value) -> std::result::Result<Vec<u8>, String> {
    let pretty = || {
        let mut out = serde_json::to_vec_pretty(v).expect("JSON serializes");
        out.push(b'\n');
        out
    };
    let m = v.as_object().ok_or("it isn't a JSON object")?;
    let bytes = match kind {
        FileKind::ObjectFile => crate::object_layout::canonical_object(rel, &serde_json::to_vec(v).expect("JSON serializes")).map_err(|e| e.to_string())?,
        FileKind::ObjectRoot => {
            let out = crate::object_layout::canonical_root(&serde_json::to_vec(v).expect("JSON serializes")).map_err(|e| e.to_string())?;
            // The root file's writer knows its keys only: one it doesn't is kept, in the plain form.
            if crate::json::strict_json(&out).ok().as_ref() == Some(v) { out } else { pretty() }
        }
        FileKind::TerrainRoot => crate::terrain_layout::Layout::parse_unchecked(&pretty()).and_then(|l| l.to_json()).map_err(|e| e.to_string())?,
        FileKind::TriggerRoot => crate::trigger_layout::root_json(m),
        FileKind::Category | FileKind::Comment => crate::trigger_layout::line(m.clone()),
        FileKind::Gui => {
            let mut s = String::new();
            crate::trigger_layout::layout(v, "", true, &mut s);
            s.push('\n');
            s.into_bytes()
        }
        FileKind::CampaignInfo => {
            // What pack makes of it: the campaign info's own codec has to take it.
            let out = pretty();
            let codecs = crate::codec::Registry::default();
            let (name, codec) = codecs.for_project_path("war3campaign.w3f.json").ok_or("no codec reads campaign info")?;
            codec.encode(&name, &out).map_err(|e| e.to_string())?;
            out
        }
        _ => pretty(),
    };
    // What is written must read back as what was merged. An object file and terrain.json went through the project's
    // own reader and writer (which refuse unknown keys and write their own forms), so what they give is what pack reads.
    if !matches!(kind, FileKind::ObjectFile | FileKind::TerrainRoot | FileKind::ObjectRoot) && crate::json::strict_json(&bytes).ok().as_ref() != Some(v) {
        return Err("it wouldn't read back as merged".into());
    }
    Ok(bytes)
}

// ---- line files ----

/// A file's lines without their line breaks (`\n`, `\r\n`), and whether it used `\r\n`.
fn lines(b: &[u8]) -> Option<(Vec<String>, bool)> {
    let text = std::str::from_utf8(b).ok()?;
    let crlf = text.contains("\r\n");
    Some((text.lines().map(str::to_string).collect(), crlf))
}

fn join_lines(lines: &[String], crlf: bool) -> Vec<u8> {
    if lines.is_empty() {
        return Vec::new();
    }
    let eol = if crlf { "\r\n" } else { "\n" };
    let mut s = lines.join(eol);
    s.push_str(eol);
    s.into_bytes()
}

/// An `order.txt`: entries present as the sides say (`present3`), in the merged order.
fn order_list(ctx: &mut Ctx, base: &[u8], ours: &[u8], theirs: &[u8]) -> Option<Vec<u8>> {
    let clean = |l: Vec<String>| -> Vec<String> {
        let mut seen = BTreeSet::new();
        l.into_iter().filter(|x| !x.trim().is_empty() && seen.insert(x.clone())).collect()
    };
    let (b, _) = lines(base)?;
    let (o, crlf) = lines(ours)?;
    let (t, _) = lines(theirs)?;
    let (b, o, t) = (clean(b), clean(o), clean(t));
    let (order, other) = order3(&b, &o, &t, true);
    let order = match other {
        None => order,
        Some(theirs_order) => {
            let shown = |l: Option<&Vec<String>>| engine::cut(&l.map(|l| l.join(", ")).unwrap_or_default());
            ctx.conflict("order", "the order", true, Some(&order), Some(&theirs_order), &shown).unwrap_or(order)
        }
    };
    let (sb, so, st): (BTreeSet<&String>, BTreeSet<&String>, BTreeSet<&String>) = (b.iter().collect(), o.iter().collect(), t.iter().collect());
    let kept: Vec<String> = order.iter().filter(|x| present3(sb.contains(x), so.contains(x), st.contains(x))).cloned().collect();
    Some(join_lines(&kept, crlf))
}

/// A `variables.json`: one variable per line, by name.
fn variables(ctx: &mut Ctx, base: &[u8], ours: &[u8], theirs: &[u8]) -> Option<Vec<u8>> {
    let read = |b: &[u8]| -> Option<(Vec<Value>, bool)> {
        let (l, crlf) = lines(b)?;
        let vars = l.iter().filter(|x| !x.trim().is_empty()).map(|x| crate::json::strict_json(x.as_bytes()).ok().filter(Value::is_object)).collect::<Option<Vec<_>>>()?;
        Some((vars, crlf))
    };
    let (b, _) = read(base)?;
    let (o, crlf) = read(ours)?;
    let (t, _) = read(theirs)?;
    static VARS: List = List { key: name_key, label: |v| format!("variable {}", text_of(v, "name")), entry: Field::Fields(whole), ordered: true };
    let merged = engine::list3(ctx, "variables", "", &VARS, &b, &o, &t, &mut engine::NoRenumber);
    Some(join_lines(&merged.iter().map(Value::to_string).collect::<Vec<_>>(), crlf))
}

// ---- strings ----

fn string_key(v: &Value) -> Option<String> {
    let s = v.as_str()?;
    let rest = s.strip_prefix("STRING")?.trim_start_matches(crate::wts::js_space);
    let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
    digits.parse::<u64>().ok().map(|n| n.to_string())
}

/// `war3map.wts`: its strings by number, each one's piece of the file as it is; what comes before the first as a whole.
fn strings(ctx: &mut Ctx, base: &[u8], ours: &[u8], theirs: &[u8], renum: &mut Renumberer) -> Option<Vec<u8>> {
    let read = |b: &[u8]| -> Option<(String, Vec<Value>)> {
        let (head, pieces) = crate::wts::pieces(std::str::from_utf8(b).ok()?)?;
        Some((head, pieces.into_iter().map(|(_, p)| Value::String(p)).collect()))
    };
    let (hb, b) = read(base)?;
    let (ho, o) = read(ours)?;
    let (ht, t) = read(theirs)?;
    for l in [&b, &o, &t] {
        renum.used.extend(l.iter().filter_map(string_key).filter_map(|k| k.parse::<u64>().ok()));
    }
    let head = value3(ctx, "head", "what comes before the first string", Some(&Value::String(hb)), Some(&Value::String(ho)), Some(&Value::String(ht)));
    static STRINGS: List = List { key: string_key, label: |v| format!("string {}", string_key(v).unwrap_or_default()), entry: Field::Whole, ordered: true };
    let merged = engine::list3(ctx, "strings", "", &STRINGS, &b, &o, &t, renum);
    let mut out = head.and_then(|h| h.as_str().map(str::to_string)).unwrap_or_default();
    let eol = if std::str::from_utf8(ours).ok()?.contains("\r\n") { "\r\n" } else { "\n" };
    let mut want = BTreeMap::new();
    for (i, p) in merged.iter().enumerate() {
        // A piece is read up to its closing brace; one put after another that has no line break at its end gets one.
        // Not the first: what comes before it (a byte order mark) is followed by it as it was read.
        if i > 0 && !out.ends_with('\n') {
            out.push_str(eol);
        }
        out.push_str(p.as_str()?);
        want.extend(crate::wts::strings(p.as_str()?));
    }
    // Read back: every string there once, with the text its piece holds.
    let back = crate::wts::pieces(&out)?;
    if back.1.len() != merged.len() || crate::wts::strings(&out) != want {
        return None;
    }
    Some(out.into_bytes())
}

// ---- renumbering ----

/// Gives the merged branch's placed object or string that met one of ours under its number a free one.
struct Renumberer<'a, 'b> {
    kind: FileKind,
    numbers: &'a mut Numbers<'b>,
    /// The numbers the three versions use.
    used: BTreeSet<u64>,
    out: Vec<Renumbered>,
}

impl Renumber for Renumberer<'_, '_> {
    fn renumber(&mut self, list_id: &str, key: &str, theirs: &Value, taken: &BTreeSet<String>) -> Option<Value> {
        use crate::terrain_objects::Kind as P;
        let from: u64 = key.parse().ok()?;
        let (ref_kind, field) = match (self.kind, list_id) {
            (FileKind::Placed(k), _) if list_id == format!("/{}", k.name()) => {
                let (_, field) = placed_number(k, theirs)?;
                (match k { P::Units => RefKind::Unit, P::Doodads => RefKind::Doodad, P::Regions => RefKind::Region }, Some(field))
            }
            (FileKind::Strings, "strings") => (RefKind::String, None),
            _ => return None,
        };
        let id = format!("{list_id}/{key}").trim_start_matches('/').to_string();
        let mut used = self.used.clone();
        used.extend(taken.iter().filter_map(|k| k.parse::<u64>().ok()));
        used.extend(self.out.iter().map(|r| r.to));
        let to = match self.numbers.assigned.get(&id) {
            Some(n) => *n,
            None => (self.numbers.alloc)(ref_kind, &used)?,
        };
        if used.contains(&to) || to >= u32::MAX as u64 && ref_kind != RefKind::String {
            return None;
        }
        let renumbered = match field {
            Some("trailer") => {
                let mut v = theirs.clone();
                *v.get_mut("trailer")?.get_mut(0)? = to.into();
                v
            }
            Some(f) => {
                let mut v = theirs.clone();
                v.as_object_mut()?.insert(f.into(), to.into());
                v
            }
            None => Value::String(crate::wts::renumbered_piece(theirs.as_str()?, to)?),
        };
        let type_id = theirs.get("id").and_then(Value::as_str).filter(|_| matches!(ref_kind, RefKind::Unit | RefKind::Doodad)).map(str::to_string);
        self.out.push(Renumbered { id, kind: ref_kind, type_id, from, to });
        Some(renumbered)
    }
}

// ---- references ----

/// Whether a byte is part of a word (a script name).
fn word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

/// Where `bytes` refer to a renumbered entry's old number, as start and end: `gg_unit_<type>_<number>` (and `gg_item_`)
/// for a unit, `gg_dest_<type>_<number>` for a doodad (the number with at least four digits, a whole word),
/// `TRIGSTR_<number>` for a string (any leading zeros). Regions are referred to by their units' `waygate`
/// (`waygates`).
pub fn references(bytes: &[u8], r: &Renumbered) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    let prefixes: Vec<String> = match r.kind {
        RefKind::Unit => ["unit", "item"].iter().map(|p| format!("gg_{p}_{}_", r.type_id.as_deref().unwrap_or(""))).collect(),
        RefKind::Doodad => vec![format!("gg_dest_{}_", r.type_id.as_deref().unwrap_or(""))],
        RefKind::String => vec!["TRIGSTR_".to_string()],
        RefKind::Region => return out,
    };
    for prefix in prefixes {
        let p = prefix.as_bytes();
        let mut at = 0;
        while let Some(i) = bytes.get(at..).and_then(|rest| rest.windows(p.len()).position(|w| w == p)).map(|i| i + at) {
            at = i + p.len();
            if i > 0 && word(bytes[i - 1]) {
                continue;
            }
            let digits = bytes[at..].iter().take_while(|b| b.is_ascii_digit()).count();
            let end = at + digits;
            if digits == 0 || bytes.get(end).is_some_and(|b| word(*b)) {
                continue;
            }
            let Some(n) = std::str::from_utf8(&bytes[at..end]).ok().and_then(|d| d.parse::<u64>().ok()) else { continue };
            let canonical = r.kind == RefKind::String || format!("{n:04}").len() == digits;
            if n == r.from && canonical {
                out.push((i, end));
            }
            at = end;
        }
    }
    out.sort();
    out
}

/// `bytes` with every reference to a renumbered entry's old number (`references`) pointing at its new one.
pub fn rewrite_references(bytes: &[u8], r: &Renumbered) -> Vec<u8> {
    let found = references(bytes, r);
    let mut out = Vec::with_capacity(bytes.len() + found.len() * 4);
    let mut last = 0;
    for (start, end) in found {
        let old = &bytes[start..end];
        let digits_at = old.iter().rposition(|b| !b.is_ascii_digit()).map_or(0, |i| i + 1);
        let new = match r.kind {
            RefKind::String => {
                let width = old.len() - digits_at;
                format!("{:0width$}", r.to, width = width.min(20))
            }
            _ => format!("{:04}", r.to),
        };
        out.extend_from_slice(&bytes[last..start + digits_at]);
        out.extend_from_slice(new.as_bytes());
        last = end;
    }
    out.extend_from_slice(&bytes[last..]);
    out
}

/// A subterrain's units file's units leading to region `r.from` (`waygate`): how many; with `rewrite`, the file with
/// them leading to `r.to` (None when it isn't a units file that can be read).
pub fn waygates(bytes: &[u8], r: &Renumbered, rewrite: bool) -> Option<(usize, Option<Vec<u8>>)> {
    let mut doc = crate::json::strict_json(bytes).ok()?;
    let units = doc.get_mut("units")?.as_array_mut()?;
    let mut n = 0;
    for u in units.iter_mut() {
        if u.get("waygate").and_then(Value::as_u64) == Some(r.from) {
            n += 1;
            if rewrite {
                u.as_object_mut()?.insert("waygate".into(), r.to.into());
            }
        }
    }
    let out = (rewrite && n > 0).then(|| {
        let mut out = serde_json::to_vec_pretty(&doc).expect("JSON serializes");
        out.push(b'\n');
        out
    });
    Some((n, out))
}
