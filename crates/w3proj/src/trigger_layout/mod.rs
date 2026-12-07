//! The trigger tree as folders, `map/triggers/`: one file per trigger, so people working on different triggers
//! edit different files, and editors and linters see each script as a file of its own.
//!
//! ```text
//! map/triggers/triggers.json              format, war3map.wtg/.wct versions, the map item, the script mode, and what
//!                                         an imported map keeps as it was (id counters, the variable table's order)
//! map/triggers/header.j                   the custom script header (header.lua in a Lua map; absent: no text)
//! map/triggers/order.txt                  the root's entries, one per line (`$name`: a variable's place in the tree)
//! map/triggers/variables.json             variables at the root (all of a Classic map's), one JSON object per line
//! map/triggers/<Folder>/_category.json    a category (type 4) or library folder (type 2)
//! map/triggers/<Folder>/order.txt, variables.json
//! map/triggers/<Folder>/<Name>.gui.json      a GUI trigger
//! map/triggers/<Folder>/<Name>.comment.json  a comment
//! map/triggers/<Folder>/<Name>.j          a custom-text trigger or script item (.vjass, .lua in a Lua map), its
//!                                         metadata in one first line `// @w3proj {…}` (`-- @w3proj {…}` in Lua)
//! ```
//!
//! This is the only layout of a map whose war3map.wtg the game's TriggerData decodes. Unpack splits war3map.wtg and
//! war3map.wct into it (`split_map`, which reads the files back and compares the bytes before they are used), pack
//! assembles them again (`assemble`); a map whose triggers can't come back byte for byte keeps both files raw. The
//! tree comes from the order of the files (`order.txt`, then entries it doesn't list, alphabetically), never from
//! parent ids: World Editor maps have categories that share an id. Imported items keep their ids, the id counters,
//! the variable table's order and the ids the import held twice (`counts`, `variableOrder`, `importedTwice`: only
//! those may stay twice, `crate::trigger_check`); new items have none, and pack gives them free ids,
//! raising a counter only for ids it gave out. Every text goes through `crate::lossless` (a zero byte is written as
//! U+10FF00), and a file that is absent means "no text" where an empty file is an empty text.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::Path;

use serde_json::{Map, Value};

use crate::codec::Registry;
use crate::folder_codec::Folder;
use crate::triggerdata::TriggerData;
use crate::wct::{self, Wct};
use crate::wtg::{self, Category, Count, Eca, Element, Item, Trigger, TriggerFile, Variable};
use crate::{Error, Result};

/// The layout's folder under `map/`.
pub const DIR: &str = "triggers";
/// The layout's folder (`crate::folder_codec`: the file layer the split terrain uses too).
pub const FOLDER: Folder = Folder::new(DIR);
/// The layout's root file, relative to `map/`.
pub const ROOT_FILE: &str = "triggers/triggers.json";
const PREFIX: &str = "triggers/";
pub const FORMAT: &str = "w3proj.triggers/1";
const FORMAT_NAME: &str = "w3proj.triggers/";
const FORMAT_MAJOR: u64 = 1;
/// The archive files the layout stands for.
pub const WTG: &str = "war3map.wtg";
pub const WCT: &str = "war3map.wct";
/// What unpack and verify call the layout where they name a file's codec.
pub const CODEC_ID: &str = "trigger-folders";
const ORDER: &str = "order.txt";
const VARIABLES: &str = "variables.json";
const CATEGORY: &str = "_category.json";
const ROOT_JSON: &str = "triggers.json";
const HEADERS: [&str; 2] = ["header.j", "header.lua"];
const BOM: [u8; 3] = [0xEF, 0xBB, 0xBF];
/// How long a file or folder name's stem may be.
const MAX_STEM: usize = 80;
/// How deep categories nest at most. Each level is a folder of map/triggers/, so far fewer fit in any system's path
/// length; only a crafted file goes past it, and walking it would run out of stack.
const MAX_DEPTH: usize = 100;
/// Byte 0 of a text, in a file (`crate::lossless` writes byte b that isn't UTF-8 as U+10FF00 + b, and reads U+10FF00 as 0).
const ZERO: &str = "\u{10FF00}";

fn bad(m: impl Into<String>) -> Error {
    Error::Format(m.into())
}

/// The map's script language, which decides `header.j` or `header.lua` and the extension of new script files.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Lang {
    Jass,
    Lua,
}

impl Lang {
    pub fn ext(self) -> &'static str {
        match self {
            Lang::Jass => ".j",
            Lang::Lua => ".lua",
        }
    }

    fn name(self) -> &'static str {
        match self {
            Lang::Jass => "JASS",
            Lang::Lua => "Lua",
        }
    }

    /// The language of a script file by its extension (`.j` and `.vjass` JASS, `.lua` Lua; any case).
    pub fn of_file(name: &str) -> Option<Lang> {
        let l = name.to_ascii_lowercase();
        if l.ends_with(".lua") {
            Some(Lang::Lua)
        } else if l.ends_with(".j") || l.ends_with(".vjass") {
            Some(Lang::Jass)
        } else {
            None
        }
    }
}

/// The map's language: war3map.w3i's `scriptType` (1: Lua), from its JSON or the raw file; JASS when there is none or
/// it can't be read (unpack and pack decide the same way, so the files' extensions agree).
pub fn language(files: &BTreeMap<String, Vec<u8>>, codecs: &Registry) -> Lang {
    let find = |name: &str| files.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, b)| b);
    let doc: Option<Value> = if let Some(json) = find("war3map.w3i.json") {
        serde_json::from_slice(json).ok()
    } else if let Some(raw) = find("war3map.w3i") {
        codecs.for_archive_name("war3map.w3i").find_map(|c| c.decode("war3map.w3i", raw).ok()).and_then(|j| serde_json::from_slice(&j).ok())
    } else {
        None
    };
    if doc.and_then(|d| d.get("scriptType").and_then(Value::as_u64)) == Some(1) {
        Lang::Lua
    } else {
        Lang::Jass
    }
}

/// Where the map script comes from (`triggers.json` `script`): made by Studio's generator and kept out of git
/// (`build/derived/`, `crate::derived`), or a source the project tracks in `map/` (the World Editor's, a hand-edited
/// one, one with code no trigger makes).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ScriptMode {
    Generated,
    Kept,
}

impl ScriptMode {
    pub fn as_str(self) -> &'static str {
        match self {
            ScriptMode::Generated => "generated",
            ScriptMode::Kept => "kept",
        }
    }

    pub fn parse(s: &str) -> Option<ScriptMode> {
        match s {
            "generated" => Some(ScriptMode::Generated),
            "kept" => Some(ScriptMode::Kept),
            _ => None,
        }
    }
}

/// The map item of a Reforged tree (type 1, the tree's root).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Root {
    pub id: Option<u32>,
    pub name: String,
    pub is_comment: u32,
    pub expanded: u32,
}

/// What a tree node is.
#[derive(Clone, Debug)]
pub enum Kind {
    /// A category (4) or library folder (2).
    Folder { ty: u32, name: String, is_comment: u32, expanded: u32 },
    /// A GUI or custom-text trigger (8), comment (16) or script item (32); its `id` and `parent` aren't used. `text`:
    /// its war3map.wct text (types 8 and 32; None: no text).
    Trigger { t: Trigger, text: Option<String> },
    /// A variable's place in the tree (64).
    Var { name: String },
}

#[derive(Clone, Debug)]
pub struct Node {
    /// The folder it is in (an index into `Tree::nodes`); None: the root.
    pub parent: Option<usize>,
    /// Kept from an import; None: new, pack gives it one.
    pub id: Option<u32>,
    pub kind: Kind,
    /// Its file or folder below `map/triggers/`, as read (`from_files`).
    pub file: Option<String>,
}

/// A variable of the map-wide table.
#[derive(Clone, Debug)]
pub struct Var {
    /// Its `id` isn't used (`id` is); its `parent` only when it has no node.
    pub v: Variable,
    pub id: Option<u32>,
    /// Whether a node in the tree places it (Reforged).
    pub node: bool,
}

/// The trigger tree between war3map.wtg + war3map.wct and the files of `map/triggers/`. Nodes are in tree order
/// (a preorder: a folder, then what is in it).
#[derive(Clone, Debug)]
pub struct Tree {
    pub reforged: bool,
    pub version: u32,
    pub unknown: u32,
    pub wct_reforged: bool,
    pub wct_version: u32,
    pub wct_comment: String,
    /// None: war3map.wct has no header slot (Classic version 0); Some(None): no text.
    pub header: Option<Option<String>>,
    /// The header's file, as read.
    pub header_file: Option<String>,
    pub root: Option<Root>,
    /// The id counters as imported (Reforged); None: worked out from the ids.
    pub counts: Option<Vec<Count>>,
    /// The variable table's order as imported, when it isn't the tree's.
    pub variable_order: Option<Vec<String>>,
    /// `importedTwice`: the stored ids the imported map held more than once, per group. Check Trigger Tree accepts a
    /// duplicate of a listed id and reports any other; written back only while the tree still holds it twice
    /// (`Tree::kept_twice`). None: `triggers.json` has no such key (a project unpacked before the record existed):
    /// every id held twice now counts as imported (`Tree::listed_twice`), and the next write records them.
    pub imported_twice: Option<Twice>,
    pub script: ScriptMode,
    pub nodes: Vec<Node>,
    pub vars: Vec<Var>,
}

/// The key of `triggers.json` that lists the import's own duplicate ids.
pub const TWICE_KEY: &str = "importedTwice";
/// Its groups: ids are told apart per group (World Editor maps share ids among folders; a folder and an item may have
/// the same number in a map another tool wrote).
const TWICE_GROUPS: [&str; 3] = ["folders", "items", "variables"];

/// Stored ids held more than once, per group: folders (categories and library folders), items (triggers, comments,
/// script items) and variables (a variable node's id is its variable's, so nodes aren't a group of their own).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Twice {
    pub folders: BTreeSet<u32>,
    pub items: BTreeSet<u32>,
    pub variables: BTreeSet<u32>,
}

impl Twice {
    pub fn is_empty(&self) -> bool {
        self.folders.is_empty() && self.items.is_empty() && self.variables.is_empty()
    }

    fn groups(&self) -> [&BTreeSet<u32>; 3] {
        [&self.folders, &self.items, &self.variables]
    }

    fn groups_mut(&mut self) -> [&mut BTreeSet<u32>; 3] {
        [&mut self.folders, &mut self.items, &mut self.variables]
    }

    fn and(&self, other: &Twice) -> Twice {
        Twice {
            folders: self.folders.intersection(&other.folders).copied().collect(),
            items: self.items.intersection(&other.items).copied().collect(),
            variables: self.variables.intersection(&other.variables).copied().collect(),
        }
    }

    /// The JSON `triggers.json` holds: one sorted list per group that has any.
    fn to_value(&self) -> Value {
        let mut m = Map::new();
        for (name, set) in TWICE_GROUPS.iter().zip(self.groups()) {
            if !set.is_empty() {
                m.insert(name.to_string(), set.iter().copied().collect::<Vec<u32>>().into());
            }
        }
        Value::Object(m)
    }

    fn parse(v: &Value, shown: &str) -> Result<Twice> {
        let at = format!("{shown}: \"{TWICE_KEY}\"");
        let o = Obj::new(v, at.clone(), &TWICE_GROUPS)?;
        let mut out = Twice::default();
        for (name, set) in TWICE_GROUPS.iter().zip(out.groups_mut()) {
            let Some(list) = o.get(name) else { continue };
            let items = list.as_array().ok_or_else(|| bad(format!("{at}: \"{name}\" isn't a list")))?;
            for x in items {
                let n = x.as_u64().filter(|n| *n <= u32::MAX as u64).ok_or_else(|| bad(format!("{at}: \"{name}\" holds {x}, not a whole number from 0 to {}", u32::MAX)))? as u32;
                if !set.insert(n) {
                    return Err(bad(format!("{at}: \"{name}\" lists {n} twice")));
                }
            }
        }
        Ok(out)
    }
}

fn type_index(ty: u32) -> usize {
    match ty {
        1 => 0,
        2 => 1,
        4 => 2,
        8 => 3,
        16 => 4,
        32 => 5,
        64 => 6,
        _ => 7,
    }
}

/// A custom-text trigger or script item: code in war3map.wct, a script file in the layout.
pub(crate) fn is_script(t: &Trigger) -> bool {
    t.ty == 32 || (t.ty == 8 && t.is_custom)
}

fn has_slot(ty: u32) -> bool {
    ty == 8 || ty == 32
}

fn item_parent(it: &Item) -> i32 {
    match it {
        Item::Category(c) => c.parent,
        Item::Trigger(t) => t.parent,
        Item::Element(e) => e.parent,
    }
}

fn item_name(it: &Item) -> &str {
    match it {
        Item::Category(c) => &c.name,
        Item::Trigger(t) => &t.name,
        Item::Element(e) => &e.name,
    }
}

/// A variable name `order.txt` can hold (`$name`, one line).
fn check_var_name(name: &str) -> std::result::Result<(), String> {
    if name.is_empty() || name.contains(['\n', '\r']) {
        Err(format!("variable name {name:?} can't be a line of order.txt"))
    } else {
        Ok(())
    }
}

mod binary;
mod pack;
mod read;
mod text;
mod write;
pub use binary::*;
pub use pack::*;
pub use read::*;
pub use text::*;
pub use write::*;

#[cfg(test)]
mod tests {
    use super::*;

    /// A Reforged war3map.wtg whose categories nest `depth` deep (each inside the one before).
    fn nested_categories(depth: u32) -> TriggerFile {
        let mut items = vec![Item::Category(Category { ty: 1, id: 0, name: "Map".into(), is_comment: 0, expanded: 1, parent: -1 })];
        items.extend((1..=depth).map(|i| Item::Category(Category { ty: 4, id: i, name: "c".into(), is_comment: 0, expanded: 1, parent: i as i32 - 1 })));
        TriggerFile { reforged: true, version: 7, counts: Vec::new(), unknown: 2, variables: Vec::new(), items }
    }

    /// Categories nested deeper than MAX_DEPTH (crafted files: the files would be a folder per level, past every
    /// system's path length) are refused, from war3map.wtg and from map/triggers/, instead of walking down until the
    /// stack runs out (which ends the app).
    #[test]
    fn nesting_past_the_limit_is_refused() {
        let w = Wct { reforged: true, version: 1, comment: String::new(), header: Some(None), texts: Vec::new() };
        let deep = from_binary(&nested_categories(200_000), &w).and_then(|t| to_files(&t, Lang::Jass, None).map(|_| ()));
        assert!(matches!(&deep, Err(e) if e.to_string().contains("nested")), "{deep:?}");
        // Control: at the limit the tree goes into folders and back.
        let tree = from_binary(&nested_categories(MAX_DEPTH as u32), &w).unwrap();
        let files = to_files(&tree, Lang::Jass, None).unwrap();
        assert_eq!(from_files(&files).unwrap().0.nodes.len(), MAX_DEPTH);
        // One level more on disk: refused when read.
        let mut deeper = files.clone();
        let longest = files.keys().max_by_key(|k| k.matches('/').count()).unwrap().clone();
        let dir = &longest[..longest.rfind('/').unwrap()];
        deeper.insert(format!("{dir}/c/c/{ORDER}"), Vec::new());
        let e = from_files(&deeper).unwrap_err();
        assert!(e.to_string().contains("nested"), "{e}");
    }

    /// `super::assemble` without the game's TriggerData.
    fn assemble(files: &BTreeMap<String, Vec<u8>>, lang: Lang) -> Result<(Vec<u8>, Vec<u8>, Vec<String>)> {
        super::assemble(files, lang, None)
    }

    fn fixture_data() -> TriggerData {
        TriggerData::parse(&std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/TriggerData.txt")).unwrap())
    }

    /// What would break war3map.wtg is refused, naming the file: a zero byte in a name (`\u0000`, or U+10FF00, which is
    /// one), a function TriggerData doesn't know or a wrong number of parameters (with the game's TriggerData).
    #[test]
    fn what_would_break_war3map_wtg_is_refused() {
        let data = fixture_data();
        let (wtg_bytes, wct_bytes) = sample_map(false);
        let files = split_map(&wtg_bytes, &wct_bytes, &data, Lang::Jass).unwrap();
        super::assemble(&files, Lang::Jass, Some(&data)).unwrap();
        let gui = "triggers/Initialization/Melee_Initialization.gui.json";
        for (from, to, why) in [
            ("\"name\": \"Melee Initialization\"", "\"name\": \"Melee\\u0000\"", "holds a zero byte"),
            ("\"name\": \"Melee Initialization\"", "\"name\": \"Melee\u{10FF00}\"", "holds a zero byte"),
            ("\"DoFooThing\"", "\"DoFooThings\"", "\"DoFooThings\" isn't a function"),
            ("{\"type\":0,\"value\":\"1.5\"}", "{\"type\":0,\"value\":\"1.5\"},{\"type\":0,\"value\":\"2\"}", "\"DoFooThing\" takes 2 parameters, the file gives 3"),
        ] {
            let mut f = files.clone();
            let text = text(&f, gui);
            assert!(text.contains(from), "{from} not in {text}");
            f.insert(gui.into(), text.replace(from, to).into_bytes());
            let e = super::assemble(&f, Lang::Jass, Some(&data)).unwrap_err().to_string();
            assert!(e.contains(why) && e.contains(gui), "{e}");
        }
    }

    /// Parameters of a call that says it has none ("hasParams": false) would be left out of war3map.wtg without a word:
    /// refused, naming the file, with and without the game's TriggerData, however deep the call is.
    #[test]
    fn parameters_of_a_call_without_parameters_are_refused() {
        let data = fixture_data();
        let (wtg_bytes, wct_bytes) = sample_map(false);
        let files = split_map(&wtg_bytes, &wct_bytes, &data, Lang::Jass).unwrap();
        let gui = "triggers/Initialization/Melee_Initialization.gui.json";
        let json = text(&files, gui);
        assert!(json.contains("\"hasParams\":true"), "{json}");
        let mut f = files.clone();
        f.insert(gui.into(), json.replace("\"hasParams\":true", "\"hasParams\":false").into_bytes());
        for data in [None, Some(&data)] {
            let e = super::assemble(&f, Lang::Jass, data).unwrap_err().to_string();
            assert!(e.contains(&format!("map/{gui}: ")) && e.contains("\"GetFooValue\"") && e.contains("hasParams"), "{e}");
        }
        // As an array index, in a parameter, in an action inside another.
        let value: Value = serde_json::from_str(&json).unwrap();
        let mut deep = value.clone();
        deep["ecas"][2]["children"][1]["params"][0]["index"] = serde_json::json!({"type": 2, "value": "x", "call": {"kind": 3, "name": "Deep", "hasParams": false, "params": [{"type": 0, "value": "1"}]}});
        f.insert(gui.into(), deep.to_string().into_bytes());
        let e = assemble(&f, Lang::Jass).unwrap_err().to_string();
        assert!(e.contains("\"Deep\"") && e.contains(gui), "{e}");
        // Control: such a call with none packs.
        deep["ecas"][2]["children"][1]["params"][0]["index"]["call"]["params"] = serde_json::json!([]);
        f.insert(gui.into(), deep.to_string().into_bytes());
        assemble(&f, Lang::Jass).unwrap();
    }

    /// What war3map.wtg version 4 (Reign of Chaos) has no field for is refused at its file, not left out; version 7
    /// takes the same files, and what version 4 reads as anyway (an array of 1, a 0 after a call) packs.
    #[test]
    fn what_version_4_cant_store_is_refused() {
        let data = fixture_data();
        let (wtg_bytes, wct_bytes) = sample_map(true);
        let v7 = split_map(&wtg_bytes, &wct_bytes, &data, Lang::Jass).unwrap();
        let as_v4 = |f: &BTreeMap<String, Vec<u8>>, version: u32| {
            let mut f = f.clone();
            let root = text(&f, ROOT_FILE);
            assert!(root.contains("\"version\": 7"), "{root}");
            f.insert(ROOT_FILE.into(), root.replace("\"version\": 7", &format!("\"version\": {version}")).into_bytes());
            f
        };
        let (plain, _, _) = super::assemble(&as_v4(&v7, 4), Lang::Jass, Some(&data)).unwrap();
        wtg::parse(&plain, &data).unwrap();
        let gui = "triggers/Initialization/Melee_Initialization.gui.json";
        let edit = |path: &str, change: &dyn Fn(&mut Value)| {
            let mut f = v7.clone();
            let mut v: Value = serde_json::from_str(&text(&f, path)).unwrap();
            change(&mut v);
            f.insert(path.into(), format!("{v}\n").into_bytes());
            f
        };
        let vars = "triggers/variables.json";
        for (path, at, f, why) in [
            (gui, "", edit(gui, &|v| v["ecas"][3]["children"] = serde_json::json!([{"kind": 2, "group": 0, "name": "LogFoo", "enabled": true, "params": [{"type": 3, "value": "x"}], "children": []}])), "\"DoFooThing\""),
            (gui, "", edit(gui, &|v| v["ecas"][1]["params"][1]["call"]["trailer"] = 5.into()), "trailer"),
            (gui, "", edit(gui, &|v| v["isComment"] = 1.into()), "isComment"),
            ("triggers/Setup/_category.json", "", edit("triggers/Setup/_category.json", &|v| v["isComment"] = 1.into()), "isComment"),
            (vars, ":1", edit(vars, &|v| { v["isArray"] = true.into(); v["arraySize"] = 8.into(); }), "Counter"),
        ] {
            super::assemble(&f, Lang::Jass, Some(&data)).unwrap_or_else(|e| panic!("version 7 holds it: {path}: {e}"));
            let e = super::assemble(&as_v4(&f, 4), Lang::Jass, None).err().unwrap_or_else(|| panic!("{path} ({why}) was packed")).to_string();
            assert!(e.contains(&format!("map/{path}{at}: ")) && e.contains(why) && e.contains("version 4"), "{path}: {e}");
        }
        // An array of 1 is what version 4 reads every array as.
        super::assemble(&as_v4(&edit(vars, &|v| v["isArray"] = true.into()), 4), Lang::Jass, Some(&data)).unwrap();
        // A Classic version that isn't one: nothing reads the file.
        let e = assemble(&as_v4(&v7, 5), Lang::Jass).unwrap_err().to_string();
        assert!(e.contains("map/triggers/triggers.json: ") && e.contains("version"), "{e}");
    }

    #[test]
    fn the_sample_maps_split_with_the_fixtures_trigger_data() {
        let data = fixture_data();
        for classic in [false, true] {
            let (wtg_bytes, wct_bytes) = sample_map(classic);
            let files = split_map(&wtg_bytes, &wct_bytes, &data, Lang::Jass).unwrap();
            assert!(files.len() > 4, "{:?}", files.keys());
            // Control: without the functions it can't be read.
            assert!(split_map(&wtg_bytes, &wct_bytes, &TriggerData::parse(""), Lang::Jass).is_err());
        }
    }

    fn trigger(ty: u32, name: &str, custom: bool, id: u32, parent: i32) -> Item {
        Item::Trigger(Trigger {
            ty,
            name: name.into(),
            description: "two\r\nlines \"quoted\"".into(),
            is_comment: u32::from(ty == 16),
            id,
            enabled: true,
            is_custom: custom,
            initially_off: false,
            run_on_init: false,
            parent,
            ecas: Vec::new(),
        })
    }

    fn cat(ty: u32, name: &str, id: u32, parent: i32) -> Item {
        Item::Category(Category { ty, id, name: name.into(), is_comment: 0, expanded: 1, parent })
    }

    fn var(name: &str, id: u32, parent: i32) -> Variable {
        Variable { name: name.into(), ty: "integer".into(), unknown: 1, is_array: false, array_size: 1, initialized: true, initial_value: "3".into(), id, parent }
    }

    fn counts(c: &[u32]) -> Vec<Count> {
        (0..8).map(|k| Count { count: c.get(k).copied().unwrap_or(0), deleted: Vec::new() }).collect()
    }

    /// Packs files as pack does and compares with the binary.
    fn round_trip(tf: &TriggerFile, w: &Wct, lang: Lang) -> BTreeMap<String, Vec<u8>> {
        let (wtg_bytes, wct_bytes) = (wtg::write(tf), wct::write(w));
        let tree = from_binary(tf, w).unwrap();
        let files = to_files(&tree, lang, None).unwrap();
        let (a, b, _) = assemble(&files, lang).unwrap();
        assert!(a == wtg_bytes, "war3map.wtg differs");
        assert!(b == wct_bytes, "war3map.wct differs");
        files
    }

    fn text(files: &BTreeMap<String, Vec<u8>>, path: &str) -> String {
        String::from_utf8(files[path].clone()).unwrap_or_else(|_| panic!("{path} isn't UTF-8"))
    }

    /// The stage 0 selftest: texts no local map has (BOM, CR-only, code pages, a real U+10FF00, a first line that
    /// looks like frontmatter, zero bytes inside, BOM-only, empty and missing texts) come back in JASS and Lua.
    #[test]
    fn texts_no_map_has_come_back_byte_for_byte() {
        let raw: Vec<Option<Vec<u8>>> = vec![
            Some(b"\xEF\xBB\xBFfunction A takes nothing returns nothing\r\nendfunction\r\n".to_vec()),
            Some(b"line1\rline2\r".to_vec()),
            Some(b"mixed\r\nlf\nend".to_vec()),
            Some(b"// \xC7\xD1\xB1\xB9 cp949\r\nx\xFF\r\n".to_vec()),
            Some("real \u{10FF00} and \u{10FFFF}\n".as_bytes().to_vec()),
            Some(b"// @w3proj {\"type\":32}\nbody\n".to_vec()),
            Some(b"-- @w3proj {\"type\":32}\nbody\n".to_vec()),
            Some(b"zero\x00inside\x00\x00".to_vec()),
            Some(b"\n\n\n".to_vec()),
            Some(Vec::new()),
            Some(b"\xEF\xBB\xBF".to_vec()),
            Some(b"no newline at all".to_vec()),
        ];
        let mut items = vec![cat(1, "T.w3x", 0, -1)];
        for k in 0..raw.len() {
            items.push(trigger(32, &format!("Script {k}"), true, (5 << 24) | k as u32, 0));
        }
        // A GUI trigger with no text slot content and one with dormant custom text.
        items.push(trigger(8, "Gui", false, 3 << 24, 0));
        items.push(trigger(8, "Gui with text", false, (3 << 24) | 1, 0));
        let mut texts: Vec<Option<String>> = raw.iter().map(|t| t.as_ref().map(|b| crate::lossless::decode(b))).collect();
        texts.push(None);
        texts.push(Some("dormant\0".into()));
        let tf = TriggerFile { reforged: true, version: 7, counts: counts(&[1, 0, 0, 2, 0, raw.len() as u32]), unknown: 2, variables: Vec::new(), items };
        let w = Wct { reforged: true, version: 1, comment: "c".into(), header: Some(Some(crate::lossless::decode(b"\xEF\xBB\xBFheader\n"))), texts };
        for lang in [Lang::Jass, Lang::Lua] {
            let files = round_trip(&tf, &w, lang);
            assert!(files.contains_key(&format!("triggers/header{}", lang.ext())));
            // Zero bytes are written as U+10FF00, so the file is plain text.
            let zero = files.iter().find(|(k, _)| k.contains("Script_7")).unwrap();
            assert!(std::str::from_utf8(zero.1).unwrap().contains("zero\u{10FF00}inside"));
            // Control: a changed text changes the output.
            let key = files.keys().find(|k| k.contains("Script_1.")).unwrap().clone();
            let mut changed = files.clone();
            changed.get_mut(&key).unwrap().push(b'x');
            assert_ne!(assemble(&changed, lang).unwrap().1, wct::write(&w));
        }
    }

    #[test]
    fn frontmatter_keeps_the_text_exactly() {
        let meta = object(vec![("type", 32.into()), ("name", "S".into())]);
        for (body, expect) in [
            (&b"a\r\nb"[..], &b"// @w3proj {\"type\":32,\"name\":\"S\"}\r\na\r\nb"[..]),
            (b"a\nb\r\n", b"// @w3proj {\"type\":32,\"name\":\"S\"}\na\nb\r\n"),
            (b"", b"// @w3proj {\"type\":32,\"name\":\"S\"}\n"),
            (b"\xEF\xBB\xBFx\r\n", b"\xEF\xBB\xBF// @w3proj {\"type\":32,\"name\":\"S\"}\r\nx\r\n"),
            (b"one\rline", b"// @w3proj {\"type\":32,\"name\":\"S\"}\none\rline"),
        ] {
            let file = with_frontmatter(&meta, body, false);
            assert_eq!(file, expect, "{:?}", String::from_utf8_lossy(body));
            let (m, back) = split_frontmatter(&file, false).unwrap();
            assert_eq!((m.unwrap(), back.as_slice()), (meta.clone(), body));
        }
        // Lua's comment.
        let file = with_frontmatter(&meta, b"x\n", true);
        assert!(file.starts_with(b"-- @w3proj {"));
        // No frontmatter: the whole file is the text.
        assert_eq!(split_frontmatter(b"function f()\n", true).unwrap(), (None, b"function f()\n".to_vec()));
        assert_eq!(split_frontmatter(b"// @w3projection\n", false).unwrap().0, None);
    }

    #[test]
    fn malformed_frontmatter_is_an_error_with_file_and_line() {
        for (file, lua, why) in [
            (&b"// @w3proj {\"type\": 32,\nx"[..], false, "malformed frontmatter"),
            (b"// @w3proj [1]\n", false, "isn't a JSON object"),
            (b"-- @w3proj {}\n", false, "a JASS file's needs // @w3proj"),
            (b"// @w3proj {}\n", true, "a Lua file's needs -- @w3proj"),
        ] {
            assert!(split_frontmatter(file, lua).unwrap_err().contains(why), "{:?}", String::from_utf8_lossy(file));
        }
        // Through the reader: the file and line 1 are named, and an unknown key or wrong type is an error too.
        let base = minimal();
        for (body, why) in [
            ("// @w3proj {\"type\":32\n", "map/triggers/S.j:1: malformed frontmatter"),
            ("// @w3proj {\"type\":32,\"name\":\"S\",\"nmae\":1}\n", "map/triggers/S.j:1: unknown field \"nmae\""),
            ("// @w3proj {\"type\":16,\"name\":\"S\"}\n", "map/triggers/S.j:1: a script file is"),
            ("// @w3proj {\"name\":\"S\"}\n", "has no \"type\""),
        ] {
            let mut files = base.clone();
            files.insert("triggers/S.j".into(), body.as_bytes().to_vec());
            let e = from_files(&files).unwrap_err().to_string();
            assert!(e.contains(why), "{e}");
        }
    }

    /// A count in the root file at the top of the u32 range: a node without an id still gets one, and the count stays
    /// (it wraps as the field does instead of panicking in a debug build). The control: an ordinary count grows past
    /// the new id.
    #[test]
    fn a_count_at_the_top_of_its_range_does_not_overflow() {
        let tf = TriggerFile { reforged: true, version: 7, counts: counts(&[1]), unknown: 2, variables: Vec::new(), items: vec![cat(1, "M.w3x", 0, -1)] };
        let w = Wct { reforged: true, version: 1, comment: String::new(), header: Some(None), texts: Vec::new() };
        for (count, after) in [(5, 6), (u32::MAX, u32::MAX)] {
            let mut tree = from_binary(&tf, &w).unwrap();
            tree.counts = Some(counts(&[count]));
            tree.root.as_mut().expect("a Reforged tree has a root").id = None;
            let (out, _, _) = to_binary(&tree).unwrap();
            assert_eq!(out.counts[0].count, after);
        }
    }

    /// The files of an empty Reforged tree.
    fn minimal() -> BTreeMap<String, Vec<u8>> {
        let tf = TriggerFile { reforged: true, version: 7, counts: counts(&[1]), unknown: 2, variables: Vec::new(), items: vec![cat(1, "M.w3x", 0, -1)] };
        let w = Wct { reforged: true, version: 1, comment: String::new(), header: Some(None), texts: Vec::new() };
        round_trip(&tf, &w, Lang::Jass)
    }

    #[test]
    fn slugs() {
        assert_eq!(slug("Melee Initialization", "trigger"), "Melee_Initialization");
        assert_eq!(slug("a<b>c:d\"e/f\\g|h?i*j", "trigger"), "a_b_c_d_e_f_g_h_i_j");
        assert_eq!(slug("$Boss", "folder"), "_Boss");
        assert_eq!(slug(".hidden", "trigger"), "_hidden");
        assert_eq!(slug("end..", "trigger"), "end__");
        assert_eq!(slug("-----------", "comment"), "comment");
        assert_eq!(slug("", "folder"), "folder");
        assert_eq!(slug("con", "trigger"), "con_");
        // Windows refuses a device name with any extension (COM1.x_.gui.json too): the mark goes before the first dot,
        // and stays when the name is cut to 80 characters.
        assert_eq!(slug("COM1.x", "trigger"), "COM1_.x");
        assert_eq!(slug("CON.foo", "trigger"), "CON_.foo");
        assert_eq!(slug(&format!("aux.{}", "z".repeat(90)), "trigger"), format!("aux_.{}", "z".repeat(75)));
        assert_eq!(slug("Größe 한국", "trigger"), "Größe_한국");
        assert_eq!(slug(&"x".repeat(100), "trigger").chars().count(), 80);
        assert_eq!(slug(&format!("{}...", "y".repeat(78)), "trigger"), format!("{}__", "y".repeat(78)));
    }

    #[test]
    fn collisions_get_numbers_in_tree_order_in_any_case_and_across_extensions() {
        let items = vec![
            cat(1, "M.w3x", 0, -1),
            trigger(16, "-----", false, 4 << 24, 0),
            trigger(16, "-----", false, (4 << 24) | 1, 0),
            trigger(8, "Damage Engine", true, 3 << 24, 0),
            trigger(32, "Damage Engine", true, 5 << 24, 0),
            trigger(8, "damage engine", false, (3 << 24) | 1, 0),
            trigger(8, "order", false, (3 << 24) | 2, 0),
            trigger(32, "header", true, (5 << 24) | 1, 0),
            cat(4, "Damage Engine", 2 << 24, 0),
            cat(4, "$X", (2 << 24) | 1, 0),
        ];
        let tf = TriggerFile { reforged: true, version: 7, counts: counts(&[1, 0, 2, 3, 2, 2]), unknown: 2, variables: Vec::new(), items };
        let w = Wct { reforged: true, version: 1, comment: String::new(), header: Some(None), texts: vec![Some("a".into()), Some("b".into()), None, None, Some("c".into())] };
        let files = round_trip(&tf, &w, Lang::Jass);
        let order = text(&files, "triggers/order.txt");
        assert_eq!(
            order,
            "comment.comment.json\ncomment~2.comment.json\nDamage_Engine.j\nDamage_Engine~2.j\ndamage_engine~3.gui.json\norder.gui.json\nheader~2.j\nDamage_Engine\n_X\n"
        );
        assert!(files.contains_key("triggers/Damage_Engine/_category.json") && files.contains_key("triggers/_X/_category.json"));
    }

    #[test]
    fn order_txt_unlisted_and_missing_entries() {
        let items = vec![cat(1, "M.w3x", 0, -1), trigger(8, "B", false, 3 << 24, 0), trigger(8, "A", false, (3 << 24) | 1, 0), Item::Element(Element { ty: 64, id: 6 << 24, name: "v".into(), parent: 0 })];
        let tf = TriggerFile { reforged: true, version: 7, counts: counts(&[1, 0, 0, 2, 0, 0, 1]), unknown: 2, variables: vec![var("v", 6 << 24, 0)], items };
        let w = Wct { reforged: true, version: 1, comment: String::new(), header: Some(None), texts: vec![None, None] };
        let files = round_trip(&tf, &w, Lang::Jass);
        assert_eq!(text(&files, "triggers/order.txt"), "B.gui.json\nA.gui.json\n$v\n");
        let names = |files: &BTreeMap<String, Vec<u8>>| {
            let (tree, warnings) = from_files(files).unwrap();
            let names: Vec<String> = tree.nodes.iter().map(|n| match &n.kind {
                Kind::Trigger { t, .. } => t.name.clone(),
                Kind::Var { name } => format!("${name}"),
                Kind::Folder { name, .. } => name.clone(),
            }).collect();
            (names, warnings)
        };
        // No order.txt: alphabetical, the variable's node after.
        let mut f = files.clone();
        f.remove("triggers/order.txt");
        assert_eq!(names(&f).0, ["A", "B", "$v"]);
        // A file dropped in and a listed one that's gone: appended, and a warning.
        let mut f = files.clone();
        f.insert("triggers/order.txt".into(), b"Gone.gui.json\r\nB.gui.json\n\n$v\n".to_vec());
        f.insert("triggers/New.j".into(), b"function InitTrig_New takes nothing returns nothing\nendfunction\n".to_vec());
        f.insert("triggers/Lib.j".into(), b"library Lib\nendlibrary\n".to_vec());
        let (n, warnings) = names(&f);
        assert_eq!(n, ["B", "$v", "A", "Lib", "New"]);
        assert!(warnings.len() == 1 && warnings[0].contains("order.txt:1: Gone.gui.json isn't there"), "{warnings:?}");
        let (tree, _) = from_files(&f).unwrap();
        let ty = |name: &str| tree.nodes.iter().find_map(|n| match &n.kind { Kind::Trigger { t, .. } if t.name == name => Some((t.ty, t.is_custom)), _ => None }).unwrap();
        assert_eq!((ty("New"), ty("Lib")), ((8, true), (32, true)), "InitTrig_<name>: a custom-text trigger, else a script item");
        // They pack, with fresh ids from the counters.
        let (wtg_bytes, wct_bytes, _) = assemble(&f, Lang::Jass).unwrap();
        let data = TriggerData::parse("");
        let back = wtg::parse(&wtg_bytes, &data).unwrap();
        let ids: Vec<u32> = back.items.iter().filter_map(|i| if let Item::Trigger(t) = i { Some(t.id) } else { None }).collect();
        // B and A keep theirs; Lib (a script item) and New (a trigger) get the next of their counters.
        assert_eq!(ids, [3 << 24, (3 << 24) | 1, 5 << 24, (3 << 24) | 2]);
        assert_eq!(wct::parse(&wct_bytes).unwrap().texts.len(), 4);
    }

    /// Imported ids that don't follow the editor's numbering (FOE's, made by a tool) leave the counters alone; only ids
    /// pack gives out raise them.
    #[test]
    fn counters_rise_only_for_ids_pack_gave_out() {
        let items = vec![cat(1, "M.w3x", 0, -1), cat(4, "Tool", 0x1FF_F2B6, 0), trigger(8, "T", false, 0x2FF_FB90, 0x1FF_F2B6)];
        let mut c = counts(&[1, 0, 18, 3]);
        c[3].deleted = vec![9, 2, 5];
        let tf = TriggerFile { reforged: true, version: 7, counts: c.clone(), unknown: 2, variables: Vec::new(), items };
        let w = Wct { reforged: true, version: 1, comment: String::new(), header: Some(None), texts: vec![None] };
        let mut files = round_trip(&tf, &w, Lang::Jass);
        let json = text(&files, "triggers/triggers.json");
        assert!(json.contains("{\"count\":3,\"deleted\":[9,2,5]}"), "kept verbatim, unsorted: {json}");
        // A new trigger: the next id from the trigger counter, which rises past it; the others stay.
        files.insert("triggers/Tool/New.gui.json".into(), b"{\"name\":\"New\"}".to_vec());
        let (wtg_bytes, _, _) = assemble(&files, Lang::Jass).unwrap();
        let back = wtg::parse(&wtg_bytes, &TriggerData::parse("")).unwrap();
        let new = back.items.iter().find_map(|i| if let Item::Trigger(t) = i { (t.name == "New").then_some(t.id) } else { None }).unwrap();
        assert_eq!(new, (3 << 24) | 3);
        assert_eq!(back.counts[3].count, 4);
        assert_eq!((back.counts[2].count, &back.counts[3].deleted), (18, &vec![9, 2, 5]));
    }

    /// Two categories with one id (Forsaken07Interlude): the tree comes from the order, and pack writes them back.
    #[test]
    fn duplicate_category_ids_are_kept() {
        let items = vec![cat(1, "M.w3x", 0, -1), cat(4, "Initialization", 0x200_0003, 0), trigger(8, "A", false, 3 << 24, 0x200_0003), cat(4, "MapEvents", 0x200_0003, 0), trigger(8, "B", false, (3 << 24) | 1, 0x200_0003)];
        let tf = TriggerFile { reforged: true, version: 7, counts: counts(&[1, 0, 4, 2]), unknown: 2, variables: Vec::new(), items };
        let w = Wct { reforged: true, version: 1, comment: String::new(), header: Some(None), texts: vec![None, None] };
        let files = round_trip(&tf, &w, Lang::Jass);
        assert!(files.contains_key("triggers/Initialization/A.gui.json") && files.contains_key("triggers/MapEvents/B.gui.json"));
    }

    /// The ids an import holds twice (folders, items and variables, each a group of its own) are listed in
    /// triggers.json (`importedTwice`, sorted) and the files still pack byte for byte; Check Trigger Tree accepts them.
    /// A write keeps an id only while the tree still holds it twice, and never lists a new one.
    #[test]
    fn imported_duplicate_ids_are_recorded_and_kept_only_while_twice() {
        let (cat_id, trig_id, var_id) = (0x200_0003, 3 << 24, 6 << 24);
        let items = vec![
            cat(1, "M.w3x", 0, -1),
            cat(4, "Initialization", cat_id, 0),
            trigger(8, "A", false, trig_id, cat_id as i32),
            trigger(8, "C", false, trig_id, cat_id as i32),
            cat(4, "MapEvents", cat_id, 0),
            trigger(8, "B", false, trig_id | 1, cat_id as i32),
        ];
        let variables = vec![var("x", var_id | 1, -1), var("y", var_id, -1), var("z", var_id | 1, -1), var("w", var_id, -1)];
        let tf = TriggerFile { reforged: true, version: 7, counts: counts(&[1, 0, 4, 2, 0, 0, 2]), unknown: 2, variables, items };
        let w = Wct { reforged: true, version: 1, comment: String::new(), header: Some(None), texts: vec![None, None, None] };
        let files = round_trip(&tf, &w, Lang::Jass);
        // Unpack's split gives these files (it packs them back and compares the bytes).
        assert_eq!(split_map(&wtg::write(&tf), &wct::write(&w), &TriggerData::parse(""), Lang::Jass).unwrap(), files);
        let root = text(&files, ROOT_FILE);
        assert!(root.contains("\"importedTwice\": {\"folders\":[33554435],\"items\":[50331648],\"variables\":[100663296,100663297]}\n"), "{root}");
        assert_eq!(crate::trigger_check::check(&files, Some(Lang::Jass)), Vec::new(), "the import's own duplicates are accepted");
        // Control: a map without duplicates has an empty one.
        assert_eq!(from_binary(&tf, &w).unwrap().imported_twice.unwrap().items, BTreeSet::from([trig_id]));
        let (single, single_w) = classic();
        assert!(text(&to_files(&from_binary(&single, &single_w).unwrap(), Lang::Jass, None).unwrap(), ROOT_FILE).contains("\"importedTwice\": {}\n"), "a map without duplicates: the key, empty");
        // C deleted (a save): the items' id is no longer twice, so the list loses it; the others stay.
        let (mut tree, _) = from_files(&files).unwrap();
        let c = tree.nodes.iter().position(|n| matches!(&n.kind, Kind::Trigger { t, .. } if t.name == "C")).unwrap();
        tree.nodes.remove(c);
        let after = to_files(&tree, Lang::Jass, Some(&tree)).unwrap();
        let root = text(&after, ROOT_FILE);
        assert!(root.contains("\"importedTwice\": {\"folders\":[33554435],\"variables\":[100663296,100663297]}\n"), "{root}");
        // C back with the same id (a merge): no longer the import's, so reported; the read tree lists nothing new.
        let mut back = after.clone();
        back.insert("triggers/Initialization/C.gui.json".into(), files["triggers/Initialization/C.gui.json"].clone());
        let (t, _) = from_files(&back).unwrap();
        assert!(t.imported_twice.as_ref().unwrap().items.is_empty() && t.kept_twice().items.is_empty());
        assert!(crate::trigger_check::check(&back, Some(Lang::Jass)).iter().any(|i| i.code == "duplicateId"));
        // Reading: sorted on write, an id listed twice or not a number is refused, an unknown group too.
        let with = |v: &str| {
            let mut f = files.clone();
            let r = root_with(&f, v);
            f.insert(ROOT_FILE.into(), r.into_bytes());
            f
        };
        let f = with("{\"items\":[50331648,7],\"folders\":[]}");
        let (t, _) = from_files(&f).unwrap();
        assert_eq!(t.imported_twice.as_ref().unwrap().items, BTreeSet::from([7, trig_id]));
        assert!(text(&to_files(&t, Lang::Jass, Some(&t)).unwrap(), ROOT_FILE).contains("\"importedTwice\": {\"items\":[50331648]}"), "7 isn't twice, the folders' id isn't listed: kept only what is");
        for (bad, why) in [("{\"items\":[7,7]}", "lists 7 twice"), ("{\"items\":[-1]}", "not a whole number"), ("{\"items\":7}", "isn't a list"), ("{\"nodes\":[]}", "unknown field \"nodes\""), ("[]", "not a JSON object")] {
            let e = from_files(&with(bad)).unwrap_err().to_string();
            assert!(e.contains(why) && e.contains(TWICE_KEY), "{bad}: {e}");
        }
    }

    /// triggers.json with its `importedTwice` replaced by `v`.
    fn root_with(files: &BTreeMap<String, Vec<u8>>, v: &str) -> String {
        let root = text(files, ROOT_FILE);
        let start = root.find("\"importedTwice\": ").unwrap() + "\"importedTwice\": ".len();
        let end = start + root[start..].find('\n').unwrap();
        format!("{}{v}{}", &root[..start], &root[end..])
    }

    fn classic() -> (TriggerFile, Wct) {
        let items = vec![cat(4, "Init", 5, -1), cat(4, "Other", 7, -1), trigger(8, "Melee", false, 0, 5), trigger(8, "Custom", true, 1, 7)];
        let variables = vec![var("b", 0, -1), var("a", 1, -1)];
        let tf = TriggerFile { reforged: false, version: 7, counts: Vec::new(), unknown: 2, variables, items };
        let w = Wct { reforged: false, version: 1, comment: String::new(), header: Some(Some("h\n".into())), texts: vec![None, Some("function InitTrig_Custom takes nothing returns nothing\nendfunction\n".into())] };
        (tf, w)
    }

    #[test]
    fn classic_maps_have_no_root_ids_or_nesting_and_refuse_what_they_cant_hold() {
        let (tf, w) = classic();
        let files = round_trip(&tf, &w, Lang::Jass);
        let root = text(&files, "triggers/triggers.json");
        assert!(!root.contains("\"root\"") && !root.contains("counts"), "{root}");
        assert_eq!(text(&files, "triggers/Init/_category.json"), "{\"type\":4,\"id\":5,\"name\":\"Init\",\"isComment\":0}\n");
        assert!(!text(&files, "triggers/Init/Melee.gui.json").contains("\"id\""));
        assert!(!text(&files, "triggers/variables.json").contains("\"id\""));
        assert!(!text(&files, "triggers/triggers.json").contains("variableOrder"));
        // A version 4 file too.
        let mut v4 = tf.clone();
        v4.version = 4;
        round_trip(&v4, &w, Lang::Jass);
        for (path, body, why) in [
            ("triggers/Init/Sub/_category.json", "{\"name\":\"Sub\"}", "a folder inside a folder"),
            ("triggers/Init/C.comment.json", "{\"name\":\"C\"}", "is a comment"),
            ("triggers/Init/S.j", "// @w3proj {\"type\":32,\"name\":\"S\"}\n", "is a script item"),
            ("triggers/Root.gui.json", "{\"name\":\"R\"}", "outside every category"),
            ("triggers/Lib/_category.json", "{\"type\":2,\"name\":\"Lib\"}", "library folder"),
        ] {
            let mut f = files.clone();
            f.insert(path.into(), body.as_bytes().to_vec());
            let e = assemble(&f, Lang::Jass).unwrap_err().to_string();
            assert!(e.contains(why) && e.contains("Classic"), "{path}: {e}");
        }
        // A variable node ($ in order.txt) can't be either.
        let mut f = files.clone();
        f.insert("triggers/order.txt".into(), b"Init\nOther\n$a\n".to_vec());
        assert!(assemble(&f, Lang::Jass).unwrap_err().to_string().contains("places a variable in the tree"));
        // A script file without frontmatter is a custom-text trigger in a Classic map.
        let mut f = files.clone();
        f.insert("triggers/Init/Plain.j".into(), b"// code\n".to_vec());
        let (tree, _) = from_files(&f).unwrap();
        assert!(tree.nodes.iter().any(|n| matches!(&n.kind, Kind::Trigger { t, .. } if t.name == "Plain" && t.ty == 8 && t.is_custom)));
        assemble(&f, Lang::Jass).unwrap();
    }

    #[test]
    fn variable_order_is_kept_when_it_isnt_the_trees_and_dropped_when_it_no_longer_fits() {
        let items = vec![cat(1, "M.w3x", 0, -1), cat(4, "F", 2 << 24, 0), Item::Element(Element { ty: 64, id: 6 << 24, name: "a".into(), parent: 2 << 24 }), Item::Element(Element { ty: 64, id: (6 << 24) | 1, name: "b".into(), parent: 0 })];
        let variables = vec![var("b", (6 << 24) | 1, 0), var("a", 6 << 24, 2 << 24)];
        let tf = TriggerFile { reforged: true, version: 7, counts: counts(&[1, 0, 1, 0, 0, 0, 2]), unknown: 2, variables, items };
        let w = Wct { reforged: true, version: 1, comment: String::new(), header: Some(None), texts: Vec::new() };
        let files = round_trip(&tf, &w, Lang::Jass);
        assert!(text(&files, "triggers/triggers.json").contains("\"variableOrder\": [\n    \"b\",\n    \"a\"\n  ]"));
        assert_eq!(text(&files, "triggers/F/order.txt"), "$a\n");
        // A variable added by hand: the order no longer lists them all, so the tree's order is used, with a warning.
        let mut f = files.clone();
        let mut root_vars = text(&f, "triggers/variables.json");
        root_vars.push_str("{\"name\":\"c\",\"type\":\"real\"}\n");
        f.insert("triggers/variables.json".into(), root_vars.into_bytes());
        let (wtg_bytes, _, warnings) = assemble(&f, Lang::Jass).unwrap();
        assert!(warnings.iter().any(|w| w.contains("variableOrder")), "{warnings:?}");
        let back = wtg::parse(&wtg_bytes, &TriggerData::parse("")).unwrap();
        assert_eq!(back.variables.iter().map(|v| v.name.as_str()).collect::<Vec<_>>(), ["a", "b", "c"]);
        // Defined twice: alike is a warning, otherwise an error.
        let mut f = files.clone();
        let line = String::from_utf8(f["triggers/variables.json"].clone()).unwrap();
        f.insert("triggers/F/variables.json".into(), format!("{}{line}", text(&files, "triggers/F/variables.json")).into_bytes());
        let (_, _, warnings) = assemble(&f, Lang::Jass).unwrap();
        assert!(warnings.iter().any(|w| w.contains("also defined")), "{warnings:?}");
        f.insert("triggers/F/variables.json".into(), line.replace("integer", "real").into_bytes());
        assert!(assemble(&f, Lang::Jass).unwrap_err().to_string().contains("differently"));
    }

    /// A Reforged variable with no node in the tree (its own parent kept) goes into the root's variables.json, marked.
    #[test]
    fn variables_without_a_node_come_back() {
        let items = vec![cat(1, "M.w3x", 0, -1), cat(4, "F", 2 << 24, 0)];
        let variables = vec![var("loose", 6 << 24, -1), var("parented", (6 << 24) | 1, 2 << 24)];
        let tf = TriggerFile { reforged: true, version: 7, counts: counts(&[1, 0, 1, 0, 0, 0, 2]), unknown: 2, variables, items };
        let w = Wct { reforged: true, version: 1, comment: String::new(), header: Some(None), texts: Vec::new() };
        let files = round_trip(&tf, &w, Lang::Jass);
        let vars = text(&files, "triggers/variables.json");
        assert!(vars.contains("\"name\":\"loose\"") && vars.contains("\"node\":false") && vars.contains("\"parent\":33554432"), "{vars}");
        assert!(!text(&files, "triggers/order.txt").contains('$'));
    }

    /// The strings the map refers to (`TRIGSTR_…`) are found in the trigger files, so pack's pruning keeps them.
    #[test]
    fn string_references_in_trigger_files_are_found() {
        let mut files = minimal();
        files.insert("triggers/G.gui.json".into(), b"{\"name\":\"TRIGSTR_012\"}".to_vec());
        files.insert("triggers/L.vjass".into(), b"// @w3proj {\"type\":32,\"name\":\"L\"}\ncall BJDebugMsg(\"TRIGSTR_013\")\n".to_vec());
        let refs = crate::wts::map_string_refs(&files, &Registry::default()).unwrap();
        assert!(refs.contains(&crate::wts::StringNum::from_u64(12)) && refs.contains(&crate::wts::StringNum::from_u64(13)), "{refs:?}");
    }

    #[test]
    fn no_text_and_empty_text_are_told_apart_by_the_file() {
        let tf = TriggerFile { reforged: true, version: 7, counts: counts(&[1]), unknown: 2, variables: Vec::new(), items: vec![cat(1, "M.w3x", 0, -1)] };
        let none = Wct { reforged: true, version: 1, comment: String::new(), header: Some(None), texts: Vec::new() };
        let empty = Wct { header: Some(Some(String::new())), ..none.clone() };
        assert!(!round_trip(&tf, &none, Lang::Lua).contains_key("triggers/header.lua"));
        assert_eq!(round_trip(&tf, &empty, Lang::Lua)["triggers/header.lua"], b"");
    }

    #[test]
    fn a_file_of_the_other_language_is_an_error() {
        let mut files = minimal();
        files.insert("triggers/S.lua".into(), b"-- @w3proj {\"type\":32,\"name\":\"S\"}\nx = 1\n".to_vec());
        let e = assemble(&files, Lang::Jass).unwrap_err().to_string();
        assert!(e.contains("map/triggers/S.lua:1: a Lua file in a JASS map"), "{e}");
        assemble(&files, Lang::Lua).unwrap();
        let mut files = minimal();
        files.insert("triggers/header.j".into(), b"// h\n".to_vec());
        assert!(assemble(&files, Lang::Lua).unwrap_err().to_string().contains("header.j:1: a JASS file in a Lua map"));
    }

    #[test]
    fn a_newer_format_and_unknown_files_are_refused() {
        let mut files = minimal();
        let root = text(&files, ROOT_FILE).replace("w3proj.triggers/1", "w3proj.triggers/2");
        files.insert(ROOT_FILE.into(), root.into_bytes());
        assert!(from_files(&files).unwrap_err().to_string().contains("newer W3Proj Studio"));
        let mut files = minimal();
        files.insert("triggers/notes.txt".into(), b"x".to_vec());
        assert!(from_files(&files).unwrap_err().to_string().contains("notes.txt isn't a file of the trigger layout"));
    }

    #[test]
    fn what_the_layout_cant_hold_is_refused_at_unpack() {
        let w = Wct { reforged: true, version: 1, comment: String::new(), header: Some(None), texts: vec![None] };
        // A parent that isn't the folder before it.
        let tf = TriggerFile { reforged: true, version: 7, counts: counts(&[1]), unknown: 2, variables: Vec::new(), items: vec![cat(1, "M", 0, -1), trigger(8, "T", false, 3 << 24, 77)] };
        assert!(from_binary(&tf, &w).unwrap_err().to_string().contains("isn't in a folder before it"));
        // More texts than triggers.
        let tf = TriggerFile { items: vec![cat(1, "M", 0, -1)], ..tf };
        assert!(from_binary(&tf, &w).unwrap_err().to_string().contains("1 texts for 0 triggers"));
    }

    #[test]
    fn existing_items_keep_their_file_names() {
        let items = vec![cat(1, "M.w3x", 0, -1), trigger(16, "---", false, 4 << 24, 0), trigger(16, "---", false, (4 << 24) | 1, 0), trigger(16, "---", false, (4 << 24) | 2, 0)];
        let tf = TriggerFile { reforged: true, version: 7, counts: counts(&[1, 0, 0, 0, 3]), unknown: 2, variables: Vec::new(), items };
        let w = Wct { reforged: true, version: 1, comment: String::new(), header: Some(None), texts: Vec::new() };
        let files = round_trip(&tf, &w, Lang::Jass);
        assert_eq!(text(&files, "triggers/order.txt"), "comment.comment.json\ncomment~2.comment.json\ncomment~3.comment.json\n");
        let (old, _) = from_files(&files).unwrap();
        // The first one deleted: the others keep comment~2 and comment~3.
        let mut tf2 = tf.clone();
        tf2.items.remove(1);
        let tree = from_binary(&tf2, &w).unwrap();
        let again = to_files(&tree, Lang::Jass, Some(&old)).unwrap();
        assert_eq!(text(&again, "triggers/order.txt"), "comment~2.comment.json\ncomment~3.comment.json\n");
        // Control: without the files on disk they would be renumbered.
        assert_eq!(text(&to_files(&tree, Lang::Jass, None).unwrap(), "triggers/order.txt"), "comment.comment.json\ncomment~2.comment.json\n");
    }
}
