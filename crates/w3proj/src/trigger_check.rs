//! Check Trigger Tree: what the files of `map/triggers/` (`crate::trigger_layout`) can get wrong that one file per
//! trigger doesn't stop, mostly after a Git merge: disjoint files merge without a textual conflict, not without a
//! semantic one. The Problems view (backend `triggers_check`), `w3proj triggers --check` and pack (`assemble`) run this
//! one check:
//!
//! - errors, which pack refuses: unresolved conflict markers; a file that can't be read (malformed JSON or
//!   frontmatter, an unknown field, a file the layout doesn't know); a variable defined twice differently; names that
//!   differ only in case in one folder (they can't both be checked out on Windows or macOS); a script file in the
//!   other language; two folders, two triggers/comments/script items or two variables with the same stored id that
//!   the import didn't have twice (a copied file, both sides of a merge adding an item); what war3map.wtg has no
//!   place for (`not_stored`).
//! - warnings: order.txt entries that name nothing there or come twice, files and folders order.txt doesn't list
//!   (they come after the listed ones, alphabetically), a variable defined twice alike (one is kept), two triggers
//!   whose names give one `gg_trg_` global, a custom-text trigger that defines another's `InitTrig_` but not its own
//!   (the map's data is sound; the generated script is what breaks, and the script checks tell that), and files
//!   made outside Studio (no frontmatter) that look like they belong elsewhere (`outside`): a script item that defines
//!   the `InitTrig_` of a trigger kept in another file, JSON of a GUI trigger under a script extension, a script whose
//!   text is in the other language than its extension. Reported only; none has a safe automatic repair.
//!
//! The ids an imported map held twice are accepted: World Editor maps have categories that share an id (16 campaign
//! maps). Unpack lists them in `triggers.json` (`importedTwice`, `trigger_layout::Twice`), and only a duplicate the
//! list doesn't name is reported (a project from before the list has no key: what it holds twice counts as listed,
//! `Tree::listed_twice`, until a write records it). Fixes are on request only (`fix`), never on pack: Renumber (the later item of a
//! stored id loses it, and pack gives it a free one), Order (order.txt written as the tree is read), Collapse (the
//! later of two alike definitions goes).

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use serde::Serialize;

use crate::trigger_layout::{self as tl, Kind, Lang, NoteKind, Tree};
use crate::wtg::{Eca, Param, Variable};
use crate::{Error, Result};

const PREFIX: &str = "triggers/";
const ORDER: &str = "order.txt";
const VARIABLES: &str = "variables.json";
const CATEGORY: &str = "_category.json";
const HEADERS: [&str; 2] = ["header.j", "header.lua"];

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    Error,
    Warning,
}

/// A repair that can be asked for.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub enum Fix {
    /// The later item of a stored id found twice loses it (pack gives it a free one).
    Renumber,
    /// order.txt written as the tree is read: listed entries that aren't there go, unlisted ones are added.
    Order,
    /// The later of two alike definitions of a variable goes.
    Collapse,
}

impl Fix {
    pub fn parse(s: &str) -> Option<Fix> {
        match s {
            "renumber" => Some(Fix::Renumber),
            "order" => Some(Fix::Order),
            "collapse" => Some(Fix::Collapse),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Fix::Renumber => "renumber",
            Fix::Order => "order",
            Fix::Collapse => "collapse",
        }
    }
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct Issue {
    pub severity: Severity,
    /// What kind of issue: conflict, malformed, variableConflict, variableTwice, duplicateId, orderMissing, orderTwice,
    /// orderNotVariable, orderUnlisted, variablePlacedTwice, caseCollision, nameCollision, initTrig, language,
    /// notStored, misplacedInitTrig, guiExport, contentLanguage.
    pub code: &'static str,
    /// The file (a project path, `map/triggers/…`).
    pub file: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<usize>,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fix: Option<Fix>,
}

impl Issue {
    /// Whether pack refuses it: every error (a stored id found twice too: the import's own duplicates aren't reported,
    /// `importedTwice`, so one that is reported is new).
    pub fn stops_pack(&self) -> bool {
        self.severity == Severity::Error
    }
}

impl std::fmt::Display for Issue {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self.line {
            Some(l) => write!(f, "{}:{l}: {}", self.file, self.message),
            None => write!(f, "{}: {}", self.file, self.message),
        }
    }
}

fn issue(severity: Severity, code: &'static str, file: &str, line: Option<usize>, message: String, fix: Option<Fix>) -> Issue {
    Issue { severity, code, file: format!("map/{file}"), line, message, fix }
}

/// A reader's error ("map/triggers/<file>[:<line>]: what") as an issue at that file and line; `fallback`: the file
/// when the message names none.
fn located(code: &'static str, e: &Error, fallback: &str) -> Issue {
    let m = e.to_string();
    let parsed = m.strip_prefix("map/").and_then(|rest| {
        let (head, what) = rest.split_once(": ")?;
        let (file, line) = match head.rsplit_once(':') {
            Some((f, n)) if n.chars().all(|c| c.is_ascii_digit()) && !n.is_empty() => (f, n.parse().ok()),
            _ => (head, None),
        };
        file.starts_with(PREFIX).then(|| (file.to_string(), line, what.to_string()))
    });
    match parsed {
        Some((file, line, what)) => issue(Severity::Error, code, &file, line, what, None),
        None => {
            // A message whose file has a space after a colon in it, or names none: as it is.
            let what = m.strip_prefix(&format!("map/{fallback}: ")).or_else(|| m.strip_prefix(&format!("map/{fallback} "))).map(str::to_string).unwrap_or(m);
            issue(Severity::Error, code, fallback, None, what, None)
        }
    }
}

/// The line (from 1) of a file's first unresolved conflict and how many there are: `<<<<<<<` opening a block that a
/// later `>>>>>>>` closes, each at the start of a line as Git writes them.
fn conflicts(bytes: &[u8]) -> Option<(usize, usize)> {
    let text = String::from_utf8_lossy(bytes);
    let marker = |l: &str, m: &str| l.strip_prefix(m).is_some_and(|rest| rest.is_empty() || rest.starts_with([' ', '\t', '\r']));
    let (mut first, mut count, mut open) = (None, 0, None);
    for (n, l) in text.split('\n').enumerate() {
        if marker(l, "<<<<<<<") {
            open = Some(n + 1);
        } else if marker(l, ">>>>>>>") {
            if let Some(at) = open.take() {
                first.get_or_insert(at);
                count += 1;
            }
        }
    }
    first.map(|f| (f, count))
}

/// The first conflict marker (its line from 1, and which) a half-resolved merge left in a file without a whole block
/// (`conflicts`): `<<<<<<<`, `|||||||`, `=======` or `>>>>>>>` where no such line can belong. JSON never has one; an
/// order.txt only as the name of a file or folder there is. A script can have any line in a block comment, a string over
/// several lines or a `//! novjass` block (`=======` under a title is common), and a trigger that isn't compiled
/// (disabled, a comment) can hold notes: only code that is compiled counts, where the marker is a syntax error.
fn leftover_marker(path: &str, bytes: &[u8], ours: &BTreeMap<&str, &[u8]>) -> Option<(usize, &'static str)> {
    let markers: Vec<(usize, &[u8], &'static str)> =
        bytes.split(|&b| b == b'\n').enumerate().filter_map(|(n, l)| crate::object_layout::conflict_marker(l).map(|m| (n, l, m))).collect();
    if markers.is_empty() {
        return None;
    }
    let (dir, name) = path.rsplit_once('/').unwrap_or(("", path));
    let found = if name == ORDER {
        markers.iter().find(|(_, l, _)| {
            let entry = format!("{dir}/{}", String::from_utf8_lossy(l.strip_suffix(b"\r").unwrap_or(l)));
            !ours.keys().any(|k| k.strip_prefix(entry.as_str()).is_some_and(|rest| rest.is_empty() || rest.starts_with('/')))
        })
    } else if let Some(lang) = Lang::of_file(name) {
        let rel = path.strip_prefix(PREFIX).unwrap_or(path);
        // Whether it is compiled doesn't depend on the map being Classic. One that can't be read is taken as compiled.
        if !HEADERS.contains(&rel) && tl::read_item(rel, bytes, false).is_ok_and(|(_, t, _)| !t.enabled || t.is_comment != 0) {
            return None;
        }
        let code = lines_in_code(bytes, lang == Lang::Lua);
        markers.iter().find(|(n, _, _)| code[*n])
    } else {
        markers.first()
    };
    found.map(|(n, _, m)| (n + 1, *m))
}

/// For each line of a script whether it starts in code: not in a block comment, a string that goes over several lines
/// or (vJASS) a `//! novjass` block. One that never closes goes to the end.
fn lines_in_code(s: &[u8], lua: bool) -> Vec<bool> {
    let find = |from: usize, what: &[u8]| s[from..].windows(what.len()).position(|w| w == what).map_or(s.len(), |k| from + k);
    let directive = |at: usize, word: &[u8]| {
        s[at..].strip_prefix(b"//!").is_some_and(|rest| {
            let rest = rest.trim_ascii_start();
            rest.starts_with(word) && rest.get(word.len()).is_none_or(|c| !c.is_ascii_alphanumeric() && *c != b'_')
        })
    };
    // Where a Lua long bracket opening at `at` ("[[", "[==[") ends; None: it isn't one.
    let long = |at: usize| {
        let level = s[at..].strip_prefix(b"[")?.iter().take_while(|c| **c == b'=').count();
        (s.get(at + 1 + level) == Some(&b'[')).then(|| {
            let close = [&b"]"[..], &vec![b'='; level], b"]"].concat();
            (find(at + 2 + level, &close) + close.len()).min(s.len())
        })
    };
    let mut out = vec![true];
    let mut i = 0;
    while i < s.len() {
        let rest = &s[i..];
        // The end of what starts here and isn't code; a plain character is its own.
        let end = if lua {
            match s[i] {
                b'-' if rest.starts_with(b"--") => long(i + 2).unwrap_or_else(|| find(i, b"\n")),
                b'[' => long(i).unwrap_or(i + 1),
                q @ (b'"' | b'\'') => {
                    let mut j = i + 1;
                    while j < s.len() && s[j] != q && s[j] != b'\n' {
                        j += match s[j..] {
                            [b'\\', b'\r', b'\n', ..] => 3,
                            [b'\\', b'z', ..] => 2 + s[j + 2..].iter().take_while(|c| c.is_ascii_whitespace()).count(),
                            [b'\\', ..] => 2,
                            _ => 1,
                        };
                    }
                    // A line break ends a string that isn't closed (and is code again).
                    if s.get(j) == Some(&q) { j + 1 } else { j.min(s.len()) }
                }
                _ => i + 1,
            }
        } else if rest.starts_with(b"//") {
            if directive(i, b"novjass") {
                let mut j = find(i, b"//!");
                while j < s.len() && !directive(j, b"endnovjass") {
                    j = find(j + 3, b"//!");
                }
                find(j, b"\n")
            } else {
                find(i, b"\n")
            }
        } else if rest.starts_with(b"/*") {
            // JassHelper's block comments nest.
            let (mut depth, mut j) = (1, i + 2);
            while j < s.len() && depth > 0 {
                let step = if s[j..].starts_with(b"/*") { depth += 1; 2 } else if s[j..].starts_with(b"*/") { depth -= 1; 2 } else { 1 };
                j += step;
            }
            j
        } else if s[i] == b'"' {
            let mut j = i + 1;
            while j < s.len() && s[j] != b'"' {
                j += if s[j] == b'\\' { 2 } else { 1 };
            }
            (j + 1).min(s.len())
        } else if s[i] == b'\'' {
            // An object code ('hfoo'), which can hold a quote.
            rest.iter().take(8).skip(1).position(|c| *c == b'\'' || *c == b'\n').filter(|k| rest[k + 1] == b'\'').map_or(i + 1, |k| i + k + 2)
        } else {
            i + 1
        };
        let plain = end == i + 1;
        out.extend(s[i..end].iter().filter(|c| **c == b'\n').map(|_| plain));
        i = end;
    }
    out
}

/// The script identifier of a name (`gg_trg_<it>`, `InitTrig_<it>`), as the app's generator makes it
/// (app/src/lib/script/names.ts `ident`): trailing white space dropped, every byte of the UTF-8 text that isn't a
/// letter, digit or `_` becomes `_`, and a trailing `_` gets a `u` after it.
pub fn ident(name: &str) -> String {
    let mut s: String = name.trim_end().bytes().map(|b| if b.is_ascii_alphanumeric() || b == b'_' { b as char } else { '_' }).collect();
    if s.ends_with('_') {
        s.push('u');
    }
    s
}

/// The `InitTrig_` names a text defines (`function InitTrig_X takes …` in JASS, `function InitTrig_X(` in Lua).
fn init_trigs(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for l in text.lines() {
        let t = l.trim_start();
        let Some(rest) = t.strip_prefix("function") else { continue };
        let rest = rest.trim_start_matches([' ', '\t']);
        if rest.len() == t.len() - "function".len() {
            continue;
        }
        if let Some(name) = rest.strip_prefix("InitTrig_") {
            let id: String = name.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '_').collect();
            if !id.is_empty() {
                out.push(id);
            }
        }
    }
    out
}

/// One definition of a variable, as read from a variables.json line.
struct Def {
    var: Variable,
    file: String,
    line: usize,
}

/// The issues of the layout in `files` (keys relative to `map/`; others aren't looked at). `lang`: the map's script
/// language (a script file of the other one is an error); None: not checked. Nothing without `map/triggers/`.
pub fn check(files: &BTreeMap<String, Vec<u8>>, lang: Option<Lang>) -> Vec<Issue> {
    let ours: BTreeMap<&str, &[u8]> = files.iter().filter(|(k, _)| k.starts_with(PREFIX)).map(|(k, v)| (k.as_str(), v.as_slice())).collect();
    let mut out = Vec::new();
    if ours.is_empty() {
        return out;
    }
    case_collisions(&ours, &mut out);
    // Unresolved conflicts first: such a file can't be read, and that error would only repeat it.
    let mut conflicted: BTreeSet<&str> = BTreeSet::new();
    for (path, bytes) in &ours {
        if let Some((line, n)) = conflicts(bytes) {
            conflicted.insert(path);
            let more = if n > 1 { format!(" (and {} more)", n - 1) } else { String::new() };
            out.push(issue(Severity::Error, "conflict", path, Some(line), format!("an unresolved merge conflict{more}: resolve it (keep one side, remove the <<<<<<< ======= >>>>>>> lines)"), None));
        } else if let Some((line, marker)) = leftover_marker(path, bytes, &ours) {
            conflicted.insert(path);
            out.push(issue(Severity::Error, "conflict", path, Some(line), format!("a merge conflict's {marker} line was left behind: finish resolving it (keep one side, remove the <<<<<<< ||||||| ======= >>>>>>> lines)"), None));
        }
    }
    let Some(root) = ours.get(tl::ROOT_FILE) else {
        out.push(issue(Severity::Error, "malformed", tl::ROOT_FILE, None, format!("is missing, so the files in map/{}/ can't be read as triggers", tl::DIR), None));
        return out;
    };
    // The root file alone tells whether it can be read, and whether the tree is Classic.
    let mut classic = false;
    if !conflicted.contains(tl::ROOT_FILE) {
        let only: BTreeMap<String, Vec<u8>> = [(tl::ROOT_FILE.to_string(), root.to_vec())].into();
        match tl::from_files(&only) {
            Ok((t, _)) => classic = !t.reforged,
            Err(e) => out.push(located("malformed", &e, tl::ROOT_FILE)),
        }
    }
    // Every other file on its own, so that all of them are told, not the first.
    let mut defs: Vec<Def> = Vec::new();
    for (path, bytes) in &ours {
        if conflicted.contains(path) || *path == tl::ROOT_FILE {
            continue;
        }
        let rel = &path[PREFIX.len()..];
        let (dir, name) = rel.rsplit_once('/').unwrap_or(("", rel));
        if name == ORDER || (dir.is_empty() && HEADERS.contains(&name)) {
            continue;
        }
        if name == VARIABLES {
            let Ok(text) = std::str::from_utf8(bytes) else {
                out.push(issue(Severity::Error, "malformed", path, None, "isn't UTF-8 text".into(), None));
                continue;
            };
            for (ln, l) in text.split('\n').enumerate() {
                let l = l.strip_suffix('\r').unwrap_or(l);
                if l.trim().is_empty() {
                    continue;
                }
                match tl::parse_variable_line(l, &format!("map/{path}:{}", ln + 1), classic) {
                    Ok((var, _, _)) => defs.push(Def { var, file: path.to_string(), line: ln + 1 }),
                    Err(e) => out.push(located("malformed", &e, path)),
                }
            }
            continue;
        }
        if !dir.is_empty() && name == CATEGORY {
            if let Err(e) = tl::parse_category(bytes, &format!("map/{path}")) {
                out.push(located("malformed", &e, path));
            }
            continue;
        }
        if let Err(e) = tl::read_item(rel, bytes, classic) {
            out.push(located("malformed", &e, path));
        }
    }
    // A variable defined twice differently: the tree can't be read (which one?). The root's definitions count as the
    // first, as the tree reads them first.
    defs.sort_by(|a, b| (a.file != format!("{PREFIX}{VARIABLES}"), &a.file, a.line).cmp(&(b.file != format!("{PREFIX}{VARIABLES}"), &b.file, b.line)));
    let mut by_name: BTreeMap<&str, Vec<&Def>> = BTreeMap::new();
    for d in &defs {
        by_name.entry(d.var.name.as_str()).or_default().push(d);
    }
    for (name, list) in &by_name {
        let Some(first) = list.first() else { continue };
        for d in &list[1..] {
            if !tl::same_variable(&first.var, &d.var) {
                let how = describe(&first.var, &d.var);
                out.push(issue(Severity::Error, "variableConflict", &d.file, Some(d.line), format!("the variable {name} is also defined in map/{}:{}, differently ({how}): keep one definition", first.file, first.line), None));
            }
        }
    }
    if out.iter().any(|i| i.severity == Severity::Error) {
        return out;
    }
    let (tree, notes) = match tl::from_files_noted(files) {
        Ok(t) => t,
        Err(e) => {
            out.push(located("malformed", &e, tl::ROOT_FILE));
            return out;
        }
    };
    for n in &notes {
        let (code, fix) = match n.kind {
            NoteKind::OrderMissing => ("orderMissing", Fix::Order),
            NoteKind::OrderTwice => ("orderTwice", Fix::Order),
            NoteKind::OrderNotVariable => ("orderNotVariable", Fix::Order),
            NoteKind::VariablePlacedTwice => ("variablePlacedTwice", Fix::Order),
            NoteKind::VariableTwice => ("variableTwice", Fix::Collapse),
        };
        out.push(issue(Severity::Warning, code, &n.file, n.line, n.message.clone(), Some(fix)));
    }
    unlisted(files, &tree, lang.unwrap_or_else(|| tree.lang_hint()), &mut out);
    duplicate_ids(&tree, &defs, &mut out);
    not_stored(&tree, &defs, &mut out);
    names(&tree, &mut out);
    outside(files, &tree, &mut out);
    if let Some(lang) = lang {
        language(&tree, lang, &mut out);
    }
    out
}

/// How two definitions of a variable differ.
fn describe(a: &Variable, b: &Variable) -> String {
    let mut d = Vec::new();
    if a.ty != b.ty {
        d.push(format!("type {} / {}", a.ty, b.ty));
    }
    if a.is_array != b.is_array || a.array_size != b.array_size {
        let arr = |v: &Variable| if v.is_array { format!("array of {}", v.array_size) } else { "no array".into() };
        d.push(format!("{} / {}", arr(a), arr(b)));
    }
    if a.initialized != b.initialized || a.initial_value != b.initial_value {
        let init = |v: &Variable| if v.initialized { format!("{:?}", v.initial_value) } else { "no initial value".into() };
        d.push(format!("initial value {} / {}", init(a), init(b)));
    }
    d.join(", ")
}

/// Names in one folder that are the same but for case: on Windows and macOS only one of them can be checked out.
fn case_collisions(ours: &BTreeMap<&str, &[u8]>, out: &mut Vec<Issue>) {
    let mut children: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for path in ours.keys() {
        let parts: Vec<&str> = path.split('/').collect();
        for d in 1..parts.len() {
            children.entry(parts[..d].join("/")).or_default().insert(parts[d].to_string());
        }
    }
    for (dir, names) in &children {
        let mut seen: HashMap<String, &String> = HashMap::new();
        for n in names {
            if let Some(first) = seen.get(&n.to_lowercase()) {
                out.push(issue(
                    Severity::Error,
                    "caseCollision",
                    &format!("{dir}/{n}"),
                    None,
                    format!("differs from {dir}/{first} only in case: Windows and macOS check out one of them; rename one"),
                    None,
                ));
            } else {
                seen.insert(n.to_lowercase(), n);
            }
        }
    }
}

/// Files and folders a folder's order.txt doesn't list (it comes after the listed ones, alphabetically). A folder
/// without an order.txt is in alphabetical order on purpose.
fn unlisted(files: &BTreeMap<String, Vec<u8>>, tree: &Tree, lang: Lang, out: &mut Vec<Issue>) {
    let Ok(canon) = tl::to_files(tree, lang, Some(tree)) else { return };
    for (path, bytes) in &canon {
        if !path.ends_with(ORDER) || path.rsplit('/').next() != Some(ORDER) {
            continue;
        }
        let Some(disk) = files.get(path) else { continue };
        let listed: BTreeSet<&str> = std::str::from_utf8(disk).unwrap_or("").split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect();
        for entry in String::from_utf8_lossy(bytes).split('\n').filter(|l| !l.is_empty()) {
            if !listed.contains(entry) {
                out.push(issue(Severity::Warning, "orderUnlisted", path, None, format!("{entry} isn't listed, so it comes after the listed entries (alphabetically)"), Some(Fix::Order)));
            }
        }
    }
}

/// The nodes and variables that hold a stored id an earlier one of their group holds too (folders are one group;
/// triggers, comments and script items another; variables a third), in tree order, except ids `triggers.json` lists
/// as the import's (`importedTwice`): (node indices, variable indices).
fn later_duplicates(tree: &Tree) -> (Vec<usize>, Vec<usize>) {
    let listed = &tree.listed_twice();
    let mut nodes = Vec::new();
    let mut folders: HashSet<u32> = HashSet::new();
    let mut items: HashSet<u32> = HashSet::new();
    for (i, n) in tree.nodes.iter().enumerate() {
        let (seen, kept) = match &n.kind {
            Kind::Folder { .. } => (&mut folders, &listed.folders),
            Kind::Trigger { .. } => (&mut items, &listed.items),
            Kind::Var { .. } => continue,
        };
        if let Some(id) = n.id {
            if !seen.insert(id) && !kept.contains(&id) {
                nodes.push(i);
            }
        }
    }
    let mut vars = Vec::new();
    let mut seen: HashSet<u32> = HashSet::new();
    for (k, v) in tree.vars.iter().enumerate() {
        if let Some(id) = v.id {
            if !seen.insert(id) && !listed.variables.contains(&id) {
                vars.push(k);
            }
        }
    }
    (nodes, vars)
}

fn node_name(tree: &Tree, i: usize) -> String {
    match &tree.nodes[i].kind {
        Kind::Folder { name, .. } | Kind::Var { name } => name.clone(),
        Kind::Trigger { t, .. } => t.name.clone(),
    }
}

fn duplicate_ids(tree: &Tree, defs: &[Def], out: &mut Vec<Issue>) {
    let (nodes, vars) = later_duplicates(tree);
    let folder = |n: &tl::Node| matches!(n.kind, Kind::Folder { .. });
    // A folder's id is in its _category.json.
    let file_of = |n: &tl::Node| match n.file.as_deref().unwrap_or("") {
        f if folder(n) => format!("{PREFIX}{f}/{CATEGORY}"),
        f => format!("{PREFIX}{f}"),
    };
    for i in nodes {
        let n = &tree.nodes[i];
        let id = n.id.unwrap_or(0);
        let first = tree.nodes[..i].iter().find(|o| folder(o) == folder(n) && o.id == Some(id));
        let other = first.map(|o| format!("map/{}", file_of(o))).unwrap_or_default();
        let line = matches!(&n.kind, Kind::Trigger { t, .. } if tl::is_script(t)).then_some(1);
        let what = if folder(n) { "folder" } else { "item" };
        out.push(issue(
            Severity::Error,
            "duplicateId",
            &file_of(n),
            line,
            format!(
                "the {what} \"{}\" has the id {id:#x}, as {other} has: two can't share one unless the imported map had them so (map/{} {}); a copied file, or both sides of a merge adding one? Renumber gives this one a new id on pack",
                node_name(tree, i),
                tl::ROOT_FILE,
                tl::TWICE_KEY
            ),
            Some(Fix::Renumber),
        ));
    }
    for k in vars {
        let v = &tree.vars[k];
        let id = v.id.unwrap_or(0);
        let at = |name: &str| defs.iter().find(|d| d.var.name == name);
        let (file, line) = at(&v.v.name).map_or((format!("{PREFIX}{VARIABLES}"), None), |d| (d.file.clone(), Some(d.line)));
        let other = tree.vars[..k].iter().find(|o| o.id == Some(id)).map(|o| o.v.name.clone()).unwrap_or_default();
        out.push(issue(
            Severity::Error,
            "duplicateId",
            &file,
            line,
            format!(
                "the variable {} has the id {id:#x}, as the variable {other} has: two can't share one unless the imported map had them so (map/{} {}); Renumber gives it a new id on pack",
                v.v.name,
                tl::ROOT_FILE,
                tl::TWICE_KEY
            ),
            Some(Fix::Renumber),
        ));
    }
}

/// What war3map.wtg has no place for, so packing would leave it out without a word (`crate::wtg::write`): parameters of
/// a call that says it has none, and in version 4 (Reign of Chaos) actions inside an action, the number after a call,
/// `isComment` and an array's size (it reads each array as one of 1). An import never has any of it. Errors, not
/// repaired: which half of the file is the wrong one isn't known.
fn not_stored(tree: &Tree, defs: &[Def], out: &mut Vec<Issue>) {
    fn param(p: &Param, v4: bool) -> Option<String> {
        if let Some(c) = &p.call {
            if !c.has_params && !c.params.is_empty() {
                return Some(format!("\"{}\" has parameters although its \"hasParams\" is false, so they wouldn't be in the map: set it to true, or remove them", c.name));
            }
            if v4 && c.trailer.is_some_and(|t| t != 0) {
                return Some(format!("\"{}\" has a \"trailer\", {V4}", c.name));
            }
            if let Some(m) = c.params.iter().find_map(|q| param(q, v4)) {
                return Some(m);
            }
        }
        p.index.as_deref().and_then(|i| param(i, v4))
    }
    fn eca(e: &Eca, v4: bool) -> Option<String> {
        if v4 && !e.children.is_empty() {
            return Some(format!("\"{}\" has actions or conditions inside it (\"children\"), {V4}", e.name));
        }
        e.params.iter().find_map(|p| param(p, v4)).or_else(|| e.children.iter().find_map(|c| eca(c, v4)))
    }
    const V4: &str = "which war3map.wtg version 4 (Reign of Chaos) can't store";
    let mut error = |file: &str, line: Option<usize>, message: String| out.push(issue(Severity::Error, "notStored", file, line, message, None));
    if !tree.reforged && tree.version != 4 && tree.version != 7 {
        error(tl::ROOT_FILE, None, format!("a Classic war3map.wtg has the version 4 or 7, not {}", tree.version));
        return;
    }
    let v4 = !tree.reforged && tree.version == 4;
    for n in &tree.nodes {
        let file = n.file.as_deref().unwrap_or("");
        match &n.kind {
            Kind::Folder { is_comment, .. } if v4 && *is_comment != 0 => error(&format!("{PREFIX}{file}/{CATEGORY}"), None, format!("\"isComment\" is {is_comment}, {V4}")),
            Kind::Trigger { t, .. } => {
                if v4 && t.is_comment != 0 {
                    error(&format!("{PREFIX}{file}"), None, format!("\"isComment\" is {}, {V4}", t.is_comment));
                }
                if let Some(m) = t.ecas.iter().find_map(|e| eca(e, v4)) {
                    error(&format!("{PREFIX}{file}"), None, m);
                }
            }
            _ => {}
        }
    }
    for d in defs.iter().filter(|d| v4 && d.var.is_array && d.var.array_size != 1) {
        error(&d.file, Some(d.line), format!("the array {} has the size {}, {V4}: only 1", d.var.name, d.var.array_size));
    }
}

/// Two triggers whose names give one `gg_trg_` global; a custom-text trigger that defines another's `InitTrig_` and
/// not its own (the map script calls `InitTrig_<its name>`).
fn names(tree: &Tree, out: &mut Vec<Issue>) {
    let mut globals: HashMap<String, usize> = HashMap::new();
    for (i, n) in tree.nodes.iter().enumerate() {
        let Kind::Trigger { t, text } = &n.kind else { continue };
        if t.ty != 8 {
            continue;
        }
        let file = format!("{PREFIX}{}", n.file.as_deref().unwrap_or(""));
        let id = ident(&t.name);
        // Only triggers the script makes code for clash (a second InitTrig_ function); World Editor maps have rows of
        // disabled "-----" separators that all give one name.
        let clashes = t.enabled && t.is_comment == 0 && t.name.chars().any(char::is_alphanumeric);
        match globals.get(&id) {
            _ if !clashes => {}
            Some(&j) => {
                let other = tree.nodes[j].file.as_deref().unwrap_or("");
                out.push(issue(
                    Severity::Warning,
                    "nameCollision",
                    &file,
                    None,
                    format!("\"{}\" and \"{}\" (map/{PREFIX}{other}) are both the trigger gg_trg_{id} in the map script: rename one", t.name, node_name(tree, j)),
                    None,
                ));
            }
            None => {
                globals.insert(id.clone(), i);
            }
        }
        if t.is_custom && t.enabled {
            if let Some(text) = text {
                let defined = init_trigs(text);
                if !defined.is_empty() && !defined.contains(&id) {
                    out.push(issue(
                        Severity::Warning,
                        "initTrig",
                        &file,
                        None,
                        format!("\"{}\" defines InitTrig_{} but not InitTrig_{id}, which the map script calls for it (renamed on one side of a merge?)", t.name, defined[0]),
                        None,
                    ));
                }
            }
        }
    }
}

/// Script files made outside Studio (no frontmatter) that look like they belong elsewhere. Only what the text itself
/// shows for certain, each a warning without a fix (what to do with the file is the user's call):
/// - `misplacedInitTrig`: a script item (read as one because it doesn't define its own `InitTrig_<file name>`) that
///   defines the `InitTrig_` of an enabled trigger kept in another file: a copy or a stray half of that trigger, whose
///   function the map script would then define twice;
/// - `guiExport`: the text is one JSON object with an `ecas` list, a GUI trigger's file under a script extension;
/// - `contentLanguage`: a `.lua` file with a JASS `function <name> takes` line, or a `.j`/`.vjass` file with a Lua
///   `function <name>(` line (JASS has no parentheses there), whatever the map's language is.
fn outside(files: &BTreeMap<String, Vec<u8>>, tree: &Tree, out: &mut Vec<Issue>) {
    for (i, n) in tree.nodes.iter().enumerate() {
        let (Kind::Trigger { t, text: Some(text) }, Some(file)) = (&n.kind, n.file.as_ref()) else { continue };
        let Some(lang) = Lang::of_file(file) else { continue };
        let Some(bytes) = files.get(&format!("{PREFIX}{file}")) else { continue };
        if !matches!(tl::split_frontmatter(bytes, lang == Lang::Lua), Ok((None, _))) {
            continue;
        }
        let path = format!("{PREFIX}{file}");
        if t.ty == 32 {
            for x in init_trigs(text) {
                let other = tree.nodes.iter().enumerate().find(|(j, o)| {
                    *j != i && matches!(&o.kind, Kind::Trigger { t: u, .. } if u.ty == 8 && u.enabled && u.is_comment == 0 && ident(&u.name) == x)
                });
                if let Some((_, o)) = other {
                    out.push(issue(
                        Severity::Warning,
                        "misplacedInitTrig",
                        &path,
                        None,
                        format!("has no frontmatter and defines InitTrig_{x}, the function of the trigger in map/{PREFIX}{}: a copy or a stray part of it? As a script item it would define that function twice; delete it, or merge it into that trigger", o.file.as_deref().unwrap_or("")),
                        None,
                    ));
                    break;
                }
            }
        }
        let trimmed = text.trim_start_matches('\u{feff}').trim();
        if trimmed.starts_with('{') && serde_json::from_str::<serde_json::Value>(trimmed).is_ok_and(|v| v.get("ecas").is_some_and(|e| e.is_array())) {
            out.push(issue(
                Severity::Warning,
                "guiExport",
                &path,
                Some(1),
                "has no frontmatter and its text is a GUI trigger's JSON (an \"ecas\" list): it belongs in a .gui.json file, as the script it would be read as is no code".into(),
                None,
            ));
        }
        let other = text.lines().any(|l| {
            let l = l.trim_start();
            match lang {
                Lang::Lua => l.strip_prefix("function ").is_some_and(|r| r.split_whitespace().nth(1) == Some("takes") && r.contains("returns")),
                Lang::Jass => l.strip_prefix("function ").is_some_and(|r| {
                    let name: String = r.trim_start().chars().take_while(|c| c.is_alphanumeric() || *c == '_').collect();
                    !name.is_empty() && r.trim_start()[name.len()..].starts_with('(')
                }),
            }
        });
        if other {
            let (is, wants) = match lang {
                Lang::Lua => ("JASS", ".j"),
                Lang::Jass => ("Lua", ".lua"),
            };
            out.push(issue(
                Severity::Warning,
                "contentLanguage",
                &path,
                None,
                format!("has no frontmatter and its text is {is} code, but the extension isn't {wants}: it is read as the other language; rename it"),
                None,
            ));
        }
    }
}

fn language(tree: &Tree, lang: Lang, out: &mut Vec<Issue>) {
    let files = tree.header_file.iter().chain(tree.nodes.iter().filter(|n| matches!(&n.kind, Kind::Trigger { t, .. } if tl::is_script(t))).filter_map(|n| n.file.as_ref()));
    for f in files {
        if Lang::of_file(f).is_some_and(|l| l != lang) {
            let (other, want) = match lang {
                Lang::Jass => ("Lua", "JASS (.j)"),
                Lang::Lua => ("JASS", "Lua (.lua)"),
            };
            out.push(issue(
                Severity::Error,
                "language",
                &format!("{PREFIX}{f}"),
                Some(1),
                format!("a {other} file in a {} map (war3map.w3i scriptType): custom texts aren't translated; rewrite it in {want}", if lang == Lang::Lua { "Lua" } else { "JASS" }),
                None,
            ));
        }
    }
}

/// The files `fixes` change (keys relative to `map/`; None: the file goes), from the layout in `files`. Only what the
/// fixes are about changes; an item's file is written as the layout writes it. Errs when the tree can't be read.
pub fn fix(files: &BTreeMap<String, Vec<u8>>, lang: Lang, fixes: &[Fix]) -> Result<BTreeMap<String, Option<Vec<u8>>>> {
    let (tree, _) = tl::from_files_noted(files).map_err(|e| Error::Format(format!("the trigger tree can't be read, so nothing can be fixed: {e}")))?;
    let issues = check(files, Some(lang));
    let mut changed: BTreeMap<String, Option<Vec<u8>>> = BTreeMap::new();
    let canon = tl::to_files(&tree, lang, Some(&tree))?;
    let mut fixed = tree.clone();
    if fixes.contains(&Fix::Renumber) {
        let (nodes, vars) = later_duplicates(&tree);
        for i in nodes {
            fixed.nodes[i].id = None;
        }
        for k in vars {
            fixed.vars[k].id = None;
            let name = fixed.vars[k].v.name.clone();
            for n in &mut fixed.nodes {
                if matches!(&n.kind, Kind::Var { name: v } if *v == name) {
                    n.id = None;
                }
            }
        }
        // The fixed tree keeps its own files' names (an item's name and id find its file).
        let after = tl::to_files(&fixed, lang, Some(&fixed))?;
        for (path, bytes) in &after {
            if canon.get(path) != Some(bytes) {
                changed.insert(path.clone(), Some(bytes.clone()));
            }
        }
    }
    let after = tl::to_files(&fixed, lang, Some(&fixed))?;
    let rewrite = |path: &str, changed: &mut BTreeMap<String, Option<Vec<u8>>>| {
        let want = after.get(path).cloned();
        if files.get(path) != want.as_ref() {
            changed.insert(path.to_string(), want);
        }
    };
    let rel = |i: &Issue| i.file.strip_prefix("map/").unwrap_or(&i.file).to_string();
    for i in &issues {
        let Some(f) = i.fix.filter(|f| fixes.contains(f)) else { continue };
        match f {
            Fix::Order => rewrite(&rel(i), &mut changed),
            Fix::Collapse => {
                let path = rel(i);
                rewrite(&path, &mut changed);
                // Its folder's order.txt may place the variable a second time.
                let order = match path.rsplit_once('/') {
                    Some((dir, _)) => format!("{dir}/{ORDER}"),
                    None => ORDER.to_string(),
                };
                rewrite(&order, &mut changed);
            }
            Fix::Renumber => {}
        }
    }
    Ok(changed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> BTreeMap<String, Vec<u8>> {
        tl::read_disk(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/trigger-folders/map")).unwrap()
    }

    fn codes(issues: &[Issue]) -> Vec<&'static str> {
        issues.iter().map(|i| i.code).collect()
    }

    fn set(f: &mut BTreeMap<String, Vec<u8>>, path: &str, text: &str) {
        f.insert(path.to_string(), text.as_bytes().to_vec());
    }

    fn text(f: &BTreeMap<String, Vec<u8>>, path: &str) -> String {
        String::from_utf8(f[path].clone()).unwrap()
    }

    /// The files with the fix's changes in them.
    fn applied(f: &BTreeMap<String, Vec<u8>>, changes: &BTreeMap<String, Option<Vec<u8>>>) -> BTreeMap<String, Vec<u8>> {
        let mut out = f.clone();
        for (p, b) in changes {
            match b {
                Some(b) => out.insert(p.clone(), b.clone()),
                None => out.remove(p),
            };
        }
        out
    }

    #[test]
    fn the_fixtures_have_nothing_to_report() {
        assert_eq!(check(&fixture(), Some(Lang::Jass)), Vec::new());
        let mini = tl::read_disk(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/mini-map/map")).unwrap();
        assert_eq!(check(&mini, Some(Lang::Jass)), Vec::new());
        assert!(check(&BTreeMap::new(), Some(Lang::Jass)).is_empty(), "no layout, nothing to check");
    }

    /// triggers.json with `"importedTwice": <json>` (the list unpack writes for an import's own duplicate ids) in place
    /// of the fixture's empty one.
    fn listed(f: &mut BTreeMap<String, Vec<u8>>, json: &str) {
        let root = text(f, tl::ROOT_FILE);
        let empty = format!("\"{}\": {{}}", tl::TWICE_KEY);
        assert!(root.contains(&empty), "{root}");
        set(f, tl::ROOT_FILE, &root.replace(&empty, &format!("\"{}\": {json}", tl::TWICE_KEY)));
    }

    /// A project unpacked before the record (no `importedTwice` key): what it holds twice counts as imported, so it
    /// still packs; the first write of triggers.json records those ids, and from then on a merge's duplicate is refused.
    #[test]
    fn a_project_from_before_the_record_packs_and_gets_it_on_the_next_write() {
        let mut f = fixture();
        let cat = |f: &BTreeMap<String, Vec<u8>>, d: &str| text(f, &format!("triggers/{d}/_category.json"));
        let init_id = id_of(&cat(&f, "Initialization"));
        let sys = cat(&f, "Systems");
        set(&mut f, "triggers/Systems/_category.json", &sys.replace(&format!("\"id\":{}", id_of(&sys)), &format!("\"id\":{init_id}")));
        let root = text(&f, tl::ROOT_FILE);
        let old = root.replace(",\n  \"importedTwice\": {}\n}\n", "\n}\n");
        assert!(old != root && !old.contains(tl::TWICE_KEY), "{root}");
        set(&mut f, tl::ROOT_FILE, &old);
        assert_eq!(check(&f, Some(Lang::Jass)), Vec::new(), "the old project's shared folder id is the import's");
        tl::assemble(&f, Lang::Jass, None).unwrap();
        assert!(fix(&f, Lang::Jass, &[Fix::Renumber]).unwrap().is_empty());
        // The next write of the tree records it.
        let (tree, _) = tl::from_files(&f).unwrap();
        assert!(tree.imported_twice.is_none());
        let written = tl::to_files(&tree, Lang::Jass, Some(&tree)).unwrap();
        let root = text(&written, tl::ROOT_FILE);
        assert!(root.contains(&format!("\"importedTwice\": {{\"folders\":[{init_id}]}}\n")), "{root}");
        set(&mut f, tl::ROOT_FILE, &root);
        assert_eq!(check(&f, Some(Lang::Jass)), Vec::new());
        // Then a trigger merged in with an existing one's id is a new duplicate: reported and refused.
        let gui = text(&f, "triggers/Initialization/Melee_Initialization.gui.json");
        set(&mut f, "triggers/Systems/Boss_Spawn.gui.json", &gui.replace("\"name\": \"Melee Initialization\"", "\"name\": \"Boss Spawn\""));
        let o = text(&f, "triggers/Systems/order.txt");
        set(&mut f, "triggers/Systems/order.txt", &format!("{o}Boss_Spawn.gui.json\n"));
        assert_eq!(codes(&check(&f, Some(Lang::Jass))), ["duplicateId"]);
        assert!(tl::assemble(&f, Lang::Jass, None).unwrap_err().to_string().contains("the item \"Boss Spawn\" has the id"));
        // Control: without the record the same merge would be taken for the import's.
        set(&mut f, tl::ROOT_FILE, &old);
        assert_eq!(check(&f, Some(Lang::Jass)), Vec::new());
    }

    fn id_of(s: &str) -> String {
        s.split("\"id\":").nth(1).unwrap().split([',', '}']).next().unwrap().trim().to_string()
    }

    /// Two folders that share an id (as World Editor maps' categories do) are the import's when triggers.json lists the
    /// id (`importedTwice`): accepted. Unlisted, they are a new duplicate (a merge's): an error at the later folder's
    /// _category.json that pack refuses, and Renumber takes the later folder's id; the files still pack after it.
    #[test]
    fn folders_sharing_an_id_kept_when_imported_else_reported_refused_and_renumbered() {
        let mut f = fixture();
        let cat = |f: &BTreeMap<String, Vec<u8>>, d: &str| text(f, &format!("triggers/{d}/_category.json"));
        let init_id = id_of(&cat(&f, "Initialization"));
        let sys = cat(&f, "Systems");
        set(&mut f, "triggers/Systems/_category.json", &sys.replace(&format!("\"id\":{}", id_of(&sys)), &format!("\"id\":{init_id}")));
        let issues = check(&f, Some(Lang::Jass));
        assert_eq!(codes(&issues), ["duplicateId"], "{issues:#?}");
        let dup = &issues[0];
        assert_eq!((dup.severity, dup.file.as_str(), dup.line, dup.fix), (Severity::Error, "map/triggers/Systems/_category.json", None, Some(Fix::Renumber)));
        assert!(dup.message.starts_with("the folder \"Systems\" has the id ") && dup.message.contains("map/triggers/Initialization/_category.json"), "{}", dup.message);
        assert!(dup.stops_pack());
        let e = tl::assemble(&f, Lang::Jass, None).unwrap_err().to_string();
        assert!(e.contains("isn't packed") && e.contains("the folder \"Systems\" has the id"), "{e}");
        let changes = fix(&f, Lang::Jass, &[Fix::Renumber]).unwrap();
        assert_eq!(changes.keys().collect::<Vec<_>>(), ["triggers/Systems/_category.json"], "only the later folder is written");
        let after = applied(&f, &changes);
        assert!(!cat(&after, "Systems").contains("\"id\""), "{}", cat(&after, "Systems"));
        assert_eq!(check(&after, Some(Lang::Jass)), Vec::new());
        let (wtg, _, _) = tl::assemble(&after, Lang::Jass, None).unwrap();
        let data = std::fs::read_to_string(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/TriggerData.txt")).unwrap();
        let back = crate::wtg::parse(&wtg, &crate::triggerdata::TriggerData::parse(&data)).unwrap();
        let folder_ids: Vec<u32> = back.items.iter().filter_map(|i| if let crate::wtg::Item::Category(c) = i { (c.ty != 1).then_some(c.id) } else { None }).collect();
        assert_eq!(folder_ids.iter().collect::<BTreeSet<_>>().len(), folder_ids.len(), "pack gave Systems a fresh id: {folder_ids:x?}");
        // Listed as the import's: accepted, packed as they are, and a fix changes nothing.
        listed(&mut f, &format!("{{\"folders\":[{init_id}]}}"));
        assert_eq!(check(&f, Some(Lang::Jass)), Vec::new(), "folders sharing an id the import had");
        tl::assemble(&f, Lang::Jass, None).unwrap();
        assert!(fix(&f, Lang::Jass, &[Fix::Renumber]).unwrap().is_empty());
        // Listed in another group (the items'): still the folders' new duplicate.
        let mut g = fixture();
        set(&mut g, "triggers/Systems/_category.json", &sys.replace(&format!("\"id\":{}", id_of(&sys)), &format!("\"id\":{init_id}")));
        listed(&mut g, &format!("{{\"items\":[{init_id}]}}"));
        assert_eq!(codes(&check(&g, Some(Lang::Jass))), ["duplicateId"]);
    }

    /// Two triggers that share an id the import didn't have twice (a file copied, both sides of a merge adding one)
    /// are reported and refused; Renumber takes the later one's id, the earlier keeps it. Listed, they are accepted.
    #[test]
    fn shared_ids_items_and_variables_reported_unless_imported_and_renumbered() {
        let mut f = fixture();
        // The GUI trigger copied into Systems under another file name.
        let gui = text(&f, "triggers/Initialization/Melee_Initialization.gui.json");
        assert!(gui.contains("\"id\""), "the fixture's trigger has an id: {gui}");
        set(&mut f, "triggers/Systems/Melee_Copy.gui.json", &gui);
        let issues = check(&f, Some(Lang::Jass));
        assert_eq!(codes(&issues), ["orderUnlisted", "duplicateId", "nameCollision"], "{issues:#?}");
        let dup = &issues[1];
        assert_eq!((dup.severity, dup.file.as_str(), dup.fix), (Severity::Error, "map/triggers/Systems/Melee_Copy.gui.json", Some(Fix::Renumber)));
        assert!(dup.message.contains("map/triggers/Initialization/Melee_Initialization.gui.json"), "{}", dup.message);
        let changes = fix(&f, Lang::Jass, &[Fix::Renumber]).unwrap();
        assert_eq!(changes.keys().collect::<Vec<_>>(), ["triggers/Systems/Melee_Copy.gui.json"], "only the later one is written");
        let after = applied(&f, &changes);
        assert!(!text(&after, "triggers/Systems/Melee_Copy.gui.json").contains("\"id\""));
        assert_eq!(text(&after, "triggers/Initialization/Melee_Initialization.gui.json"), gui, "the first keeps its id and its bytes");
        assert!(!codes(&check(&after, Some(Lang::Jass))).contains(&"duplicateId"));
        // Two branches that each added a trigger and got the same id (each synced from a World Editor save), merged:
        // reported at the later one, refused by pack; listed as the import's, accepted and packed.
        let mut f = fixture();
        let other = gui.replace("\"name\": \"Melee Initialization\"", "\"name\": \"Boss Spawn\"");
        assert_ne!(other, gui);
        set(&mut f, "triggers/Systems/Boss_Spawn.gui.json", &other);
        let o = text(&f, "triggers/Systems/order.txt");
        set(&mut f, "triggers/Systems/order.txt", &format!("{o}Boss_Spawn.gui.json\n"));
        let issues = check(&f, Some(Lang::Jass));
        assert_eq!(codes(&issues), ["duplicateId"], "{issues:#?}");
        assert!(issues[0].message.starts_with("the item \"Boss Spawn\" has the id 0x3000000, as map/triggers/Initialization/Melee_Initialization.gui.json has"), "{}", issues[0].message);
        let e = tl::assemble(&f, Lang::Jass, None).unwrap_err().to_string();
        assert!(e.contains("map/triggers/Systems/Boss_Spawn.gui.json: the item \"Boss Spawn\""), "{e}");
        let fixed = applied(&f, &fix(&f, Lang::Jass, &[Fix::Renumber]).unwrap());
        assert_eq!(check(&fixed, Some(Lang::Jass)), Vec::new());
        tl::assemble(&fixed, Lang::Jass, None).unwrap();
        let id = id_of(&gui);
        listed(&mut f, &format!("{{\"items\":[{id}]}}"));
        assert_eq!(check(&f, Some(Lang::Jass)), Vec::new());
        tl::assemble(&f, Lang::Jass, None).unwrap();
        // A variable's id twice: reported at its line.
        let mut f = fixture();
        let vars = text(&f, "triggers/variables.json");
        let first = vars.lines().next().unwrap();
        let vid = id_of(first);
        let copy = first.replacen(&format!("\"name\":\"{}\"", first.split("\"name\":\"").nth(1).unwrap().split('"').next().unwrap()), "\"name\":\"Copied\"", 1);
        assert!(copy.contains(&format!("\"id\":{vid}")) && copy.contains("Copied"), "{copy}");
        set(&mut f, "triggers/variables.json", &format!("{vars}{copy}\n"));
        let issues = check(&f, Some(Lang::Jass));
        let dup = issues.iter().find(|i| i.code == "duplicateId").unwrap_or_else(|| panic!("{issues:#?}"));
        assert_eq!((dup.file.as_str(), dup.line), ("map/triggers/variables.json", Some(vars.lines().count() + 1)));
        assert!(tl::assemble(&f, Lang::Jass, None).is_err());
        let after = applied(&f, &fix(&f, Lang::Jass, &[Fix::Renumber]).unwrap());
        assert!(!codes(&check(&after, Some(Lang::Jass))).contains(&"duplicateId"), "{:?}", check(&after, Some(Lang::Jass)));
        listed(&mut f, &format!("{{\"variables\":[{vid}]}}"));
        assert!(!codes(&check(&f, Some(Lang::Jass))).contains(&"duplicateId"));
    }

    /// Two variables.json defining one name: alike is a warning that Collapse takes back to one; different is an error
    /// naming both places, and nothing can be fixed then.
    #[test]
    fn variables_defined_twice() {
        let mut f = fixture();
        let vars = text(&f, "triggers/variables.json");
        let line = vars.lines().next().unwrap().to_string();
        let init = text(&f, "triggers/Initialization/variables.json");
        set(&mut f, "triggers/Initialization/variables.json", &format!("{init}{line}\n"));
        let issues = check(&f, Some(Lang::Jass));
        assert!(issues.iter().all(|i| i.severity == Severity::Warning), "{issues:#?}");
        let twice = issues.iter().find(|i| i.code == "variableTwice").unwrap_or_else(|| panic!("{issues:#?}"));
        assert_eq!(twice.fix, Some(Fix::Collapse));
        let changes = fix(&f, Lang::Jass, &[Fix::Collapse]).unwrap();
        assert!(changes.contains_key(&twice.file["map/".len()..]), "{changes:?}");
        let after = applied(&f, &changes);
        assert_eq!(check(&after, Some(Lang::Jass)), Vec::new());
        assert_eq!(text(&after, "triggers/variables.json"), vars, "the first definition stays as it was");
        // Different: an error at the second line, and the tree can't be read.
        let mut f = fixture();
        let other = line.replacen("\"type\":\"", "\"type\":\"x", 1);
        assert_ne!(other, line);
        set(&mut f, "triggers/Initialization/variables.json", &format!("{init}{other}\n"));
        let issues = check(&f, Some(Lang::Jass));
        assert_eq!(codes(&issues), ["variableConflict"], "{issues:#?}");
        assert!(issues[0].message.contains("differently") && issues[0].message.contains("map/triggers/") && issues[0].message.contains("type"), "{}", issues[0].message);
        assert!(fix(&f, Lang::Jass, &[Fix::Collapse]).is_err());
    }

    /// order.txt: an entry whose file is gone and a file it doesn't list are warnings; Order writes the list again.
    #[test]
    fn order_entries_missing_and_unlisted() {
        let mut f = fixture();
        let order = text(&f, "triggers/Systems/order.txt");
        set(&mut f, "triggers/Systems/order.txt", &format!("Gone.gui.json\n{order}"));
        set(&mut f, "triggers/Systems/Dropped_In.j", "function Dropped takes nothing returns nothing\nendfunction\n");
        let issues = check(&f, Some(Lang::Jass));
        assert_eq!(codes(&issues), ["orderMissing", "orderUnlisted"], "{issues:#?}");
        assert_eq!((issues[0].file.as_str(), issues[0].line), ("map/triggers/Systems/order.txt", Some(1)));
        assert!(issues[1].message.starts_with("Dropped_In.j "), "{}", issues[1].message);
        let changes = fix(&f, Lang::Jass, &[Fix::Order]).unwrap();
        assert_eq!(changes.keys().collect::<Vec<_>>(), ["triggers/Systems/order.txt"]);
        let after = applied(&f, &changes);
        assert_eq!(check(&after, Some(Lang::Jass)), Vec::new());
        assert_eq!(text(&after, "triggers/Systems/order.txt"), format!("{order}Dropped_In.j\n"));
        assert!(fix(&f, Lang::Jass, &[Fix::Renumber]).unwrap().is_empty(), "another fix changes nothing here");
    }

    /// Conflict markers are an error at their line (and the file isn't reported again as unreadable); a malformed
    /// frontmatter, an unknown field and a file the layout doesn't know are each told, not only the first.
    #[test]
    fn conflicts_and_unreadable_files_all_told() {
        let mut f = fixture();
        let order = text(&f, "triggers/order.txt");
        set(&mut f, "triggers/order.txt", &format!("<<<<<<< HEAD\n{order}=======\nOther\n>>>>>>> theirs\n"));
        let body = text(&f, "triggers/Systems/Damage_Engine.j");
        set(&mut f, "triggers/Systems/Damage_Engine.j", &body.replacen("// @w3proj {", "// @w3proj {,", 1));
        let cat = text(&f, "triggers/Initialization/_category.json");
        set(&mut f, "triggers/Initialization/_category.json", &cat.replacen("{", "{\"colour\":1,", 1));
        set(&mut f, "triggers/Systems/notes.txt", "x");
        let issues = check(&f, Some(Lang::Jass));
        let mut got: Vec<(&str, &str, Option<usize>)> = issues.iter().map(|i| (i.code, i.file.as_str(), i.line)).collect();
        got.sort();
        assert_eq!(got, [
            ("conflict", "map/triggers/order.txt", Some(1)),
            ("malformed", "map/triggers/Initialization/_category.json", None),
            ("malformed", "map/triggers/Systems/Damage_Engine.j", Some(1)),
            ("malformed", "map/triggers/Systems/notes.txt", None),
        ], "{issues:#?}");
        assert!(issues.iter().all(|i| i.severity == Severity::Error));
        assert!(issues.iter().any(|i| i.message.contains("unknown field \"colour\"")), "{issues:#?}");
    }

    const MARKERS: [&str; 5] = ["<<<<<<< HEAD", "||||||| 1a2b3c4", "=======", ">>>>>>> theirs", ">>>>>>>"];

    /// One marker a half-resolved merge left is refused at its line, in every kind of file, and pack names the place.
    #[test]
    fn a_leftover_marker_is_refused_at_its_line() {
        for marker in MARKERS {
            for eol in ["\n", "\r\n"] {
                for file in ["header.j", "order.txt", "Systems/order.txt", "Systems/Damage_Engine.j", "Initialization/Setup_Players.j", "variables.json", "triggers.json", "Initialization/_category.json", "Initialization/Melee_Initialization.gui.json"] {
                    let path = format!("triggers/{file}");
                    let mut f = fixture();
                    let t = text(&f, &path);
                    let lines = t.lines().count();
                    let gap = if t.ends_with('\n') { "" } else { "\n" };
                    set(&mut f, &path, &format!("{t}{gap}{marker}{eol}"));
                    let issues = check(&f, Some(Lang::Jass));
                    let got: Vec<_> = issues.iter().map(|i| (i.severity, i.code, i.file.clone(), i.line)).collect();
                    assert_eq!(got, [(Severity::Error, "conflict", format!("map/{path}"), Some(lines + 1))], "{marker}: {issues:#?}");
                    let e = tl::assemble(&f, Lang::Jass, None).unwrap_err().to_string();
                    assert!(e.contains(&format!("map/{path}:{}: a merge conflict's {} line", lines + 1, &marker[..7])), "{e}");
                }
            }
        }
    }

    /// A line that looks like a marker where a script can have any text is the script's own: nothing is reported and the
    /// map packs. The same line in code next to it is refused (so the place is what decides).
    #[test]
    fn marker_like_lines_in_comments_strings_and_uncompiled_triggers_are_kept() {
        let jass = |m: &str| {
            vec![
                format!("/*\nTitle\n{m}\n*/"),
                format!("/* a /* nested */\n{m}\n*/"),
                format!("//! novjass\nTitle\n{m}\n//! endnovjass"),
                format!("//====== /*\nfunction A takes nothing returns string\nreturn \"a\\\"\n{m}\n\"\nendfunction"),
                format!("// {m}\n //{m}\n  {m}x"),
            ]
        };
        let lua = |m: &str| vec![format!("--[[\nTitle\n{m}\n]]"), format!("--[==[ ]]\n{m}\n]==]"), format!("x = [[\n{m}\n]]"), format!("x = 'a\\\n{m}'"), format!("x = \"a\\z\n\n{m}\""), format!("-- {m}")];
        for m in MARKERS {
            for (ext, texts) in [("j", jass(m)), ("lua", lua(m))] {
                let is_lua = ext == "lua";
                for t in texts {
                    let seen = |t: &str| {
                        let ours: BTreeMap<&str, &[u8]> = BTreeMap::new();
                        leftover_marker(&format!("triggers/A/x.{ext}"), t.as_bytes(), &ours)
                    };
                    assert_eq!(seen(&t), None, "{t}");
                    let after = format!("{t}\n{m}\n");
                    assert_eq!(seen(&after).map(|s| s.0), Some(t.lines().count() + 1), "control: {after}");
                    let before = format!("{m}\n{t}");
                    assert_eq!(seen(&before).map(|s| s.0), Some(1), "control: {before}");
                    if !is_lua {
                        let mut f = fixture();
                        let body = text(&f, "triggers/Systems/Damage_Engine.j");
                        set(&mut f, "triggers/Systems/Damage_Engine.j", &format!("{body}\n{t}\n"));
                        assert_eq!(check(&f, Some(Lang::Jass)), Vec::new(), "{t}");
                        tl::assemble(&f, Lang::Jass, None).unwrap();
                    }
                }
            }
            // Notes in a trigger that isn't compiled.
            let file = |enabled: bool| format!("// @w3proj {{\"type\":32,\"name\":\"Notes\",\"enabled\":{enabled}}}\nTo do\n{m}\nmore\n");
            let mut f = fixture();
            let order = text(&f, "triggers/Systems/order.txt");
            set(&mut f, "triggers/Systems/order.txt", &format!("{order}Notes.j\n"));
            set(&mut f, "triggers/Systems/Notes.j", &file(false));
            assert_eq!(check(&f, Some(Lang::Jass)), Vec::new());
            set(&mut f, "triggers/Systems/Notes.j", &file(true));
            assert_eq!(codes(&check(&f, Some(Lang::Jass))), ["conflict"]);
        }
        // A quote as an object code opens no string; an unclosed Lua string ends with its line.
        assert_eq!(lines_in_code(b"x = '\"'\ny\n", false), [true, true, true]);
        assert_eq!(lines_in_code(b"x = 'abc\ny\n", true), [true, true, true]);
        // A folder that is called so.
        let mut f = fixture();
        let order = text(&f, "triggers/order.txt");
        set(&mut f, "triggers/order.txt", &format!("{order}=======\n"));
        set(&mut f, "triggers/=======/_category.json", "{\"type\":4,\"name\":\"=======\"}\n");
        assert_eq!(check(&f, Some(Lang::Jass)), Vec::new());
    }

    /// The scan for code never panics and gives one answer per line, whatever the bytes.
    #[test]
    fn lines_in_code_takes_any_bytes() {
        let parts: [&[u8]; 20] = [b"\n", b"\r\n", b"//", b"/*", b"*/", b"//!", b"novjass", b"endnovjass", b" ", b"\"", b"'", b"\\", b"\\z", b"--", b"[", b"[[", b"]=]", b"[=[", b"\xff", b"="];
        let mut seed = 7u32;
        for _ in 0..20000 {
            let mut s = Vec::new();
            for _ in 0..12 {
                seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                s.extend_from_slice(parts[(seed >> 16) as usize % parts.len()]);
            }
            for lua in [false, true] {
                assert_eq!(lines_in_code(&s, lua).len(), s.split(|c| *c == b'\n').count(), "{:?}", String::from_utf8_lossy(&s));
            }
        }
    }

    /// A key given twice (a merge that kept both sides' lines) is refused at the second one's line, in every JSON of the
    /// layout, instead of one value quietly winning.
    #[test]
    fn a_key_given_twice_is_refused_at_its_line() {
        for (file, from, to, line) in [
            ("triggers.json", "{\n", "{\n  \"version\": 7,\n", None),
            ("variables.json", "{", "{\"type\":\"unit\",", Some(1)),
            ("Initialization/_category.json", "{", "{\"name\":\"Other\",", Some(1)),
            ("Systems/Damage_Engine.j", "// @w3proj {", "// @w3proj {\"name\":\"Other\",", Some(1)),
            ("Initialization/Melee_Initialization.gui.json", "{\n", "{\n  \"name\": \"Other\",\n", None),
            ("Initialization/Melee_Initialization.gui.json", "\"params\":[", "\"params\":[],\"params\":[", None),
        ] {
            let path = format!("triggers/{file}");
            let mut f = fixture();
            let t = text(&f, &path);
            assert!(t.contains(from), "{from:?} not in {t}");
            let damaged = t.replacen(from, to, 1);
            set(&mut f, &path, &damaged);
            let key = to.split('"').nth(1).unwrap();
            // The line of the key's second place from the edit on.
            let at = t.find(from).unwrap();
            let second = damaged[at..].match_indices(&format!("\"{key}\"")).nth(1).unwrap().0 + at;
            let line = line.unwrap_or_else(|| damaged[..second].matches('\n').count() + 1);
            let issues = check(&f, Some(Lang::Jass));
            let got: Vec<_> = issues.iter().map(|i| (i.severity, i.code, i.file.clone(), i.line)).collect();
            assert_eq!(got, [(Severity::Error, "malformed", format!("map/{path}"), Some(line))], "{issues:#?}");
            assert!(issues[0].message.contains(&format!("key \"{key}\" twice")), "{}", issues[0].message);
            assert!(tl::assemble(&f, Lang::Jass, None).is_err());
        }
    }

    /// Names: case-only differences in one folder, two triggers that give one gg_trg_ global, a custom text that
    /// defines another's InitTrig_, a file in the other language.
    #[test]
    fn names_case_inittrig_and_language() {
        let mut f = fixture();
        let body = text(&f, "triggers/Systems/Damage_Engine.j");
        set(&mut f, "triggers/Systems/damage_engine.j", &body);
        let issues = check(&f, Some(Lang::Jass));
        assert!(issues.iter().any(|i| i.code == "caseCollision" && i.severity == Severity::Error), "{issues:#?}");
        let mut f = fixture();
        let setup = text(&f, "triggers/Initialization/Setup_Players.j");
        assert!(setup.contains("InitTrig_Setup_Players"), "{setup}");
        set(&mut f, "triggers/Initialization/Setup_Players.j", &setup.replace("InitTrig_Setup_Players", "InitTrig_Old_Name"));
        let issues = check(&f, Some(Lang::Jass));
        assert_eq!(codes(&issues), ["initTrig"], "{issues:#?}");
        assert!(issues[0].message.contains("InitTrig_Old_Name") && issues[0].message.contains("InitTrig_Setup_Players"));
        assert_eq!(codes(&check(&fixture(), Some(Lang::Lua))).iter().filter(|c| **c == "language").count(), 4, "the header and three script files");
    }

    /// Files made outside Studio (no frontmatter) that look misplaced: each told once, as a warning without a fix; the
    /// same text with its frontmatter, or a plain helper script, isn't.
    #[test]
    fn files_without_frontmatter_that_look_misplaced() {
        let order_for = |f: &mut BTreeMap<String, Vec<u8>>, name: &str| {
            let o = text(f, "triggers/Systems/order.txt");
            set(f, "triggers/Systems/order.txt", &format!("{o}{name}\n"));
        };
        // A copy of Setup Players' function under another name: a second definition of it.
        let mut f = fixture();
        set(&mut f, "triggers/Systems/Copy.j", "function InitTrig_Setup_Players takes nothing returns nothing\nendfunction\n");
        order_for(&mut f, "Copy.j");
        let issues = check(&f, Some(Lang::Jass));
        assert_eq!(codes(&issues), ["misplacedInitTrig"], "{issues:#?}");
        assert_eq!((issues[0].severity, issues[0].file.as_str(), issues[0].fix), (Severity::Warning, "map/triggers/Systems/Copy.j", None));
        assert!(issues[0].message.contains("map/triggers/Initialization/Setup_Players.j"), "{}", issues[0].message);
        // Control: a helper that defines nothing of a trigger's, and the same file under the trigger's own name.
        set(&mut f, "triggers/Systems/Copy.j", "function Helper takes nothing returns nothing\nendfunction\n");
        assert_eq!(check(&f, Some(Lang::Jass)), Vec::new());
        // A GUI trigger's JSON under a script extension.
        let gui = text(&fixture(), "triggers/Initialization/Melee_Initialization.gui.json");
        let mut f = fixture();
        set(&mut f, "triggers/Systems/Export.j", &gui);
        order_for(&mut f, "Export.j");
        let issues = check(&f, Some(Lang::Jass));
        assert_eq!(codes(&issues), ["guiExport"], "{issues:#?}");
        assert_eq!((issues[0].file.as_str(), issues[0].line, issues[0].fix), ("map/triggers/Systems/Export.j", Some(1), None));
        // Lua code in a .j file and JASS code in a .lua file, in either kind of map.
        let mut f = fixture();
        set(&mut f, "triggers/Systems/Lua_Code.j", "function Hello()\n  print(1)\nend\n");
        set(&mut f, "triggers/Systems/Jass_Code.lua", "function Hello takes nothing returns nothing\nendfunction\n");
        order_for(&mut f, "Lua_Code.j");
        order_for(&mut f, "Jass_Code.lua");
        let issues = check(&f, None);
        let mut got: Vec<(&str, &str)> = issues.iter().map(|i| (i.code, i.file.as_str())).collect();
        got.sort();
        assert_eq!(got, [("contentLanguage", "map/triggers/Systems/Jass_Code.lua"), ("contentLanguage", "map/triggers/Systems/Lua_Code.j")], "{issues:#?}");
        // Control: the same Lua text with a frontmatter line is Studio's own file, and told by nothing here.
        let mut f = fixture();
        set(&mut f, "triggers/Systems/Lua_Code.j", "// @w3proj {\"type\":32,\"name\":\"Lua Code\"}\nfunction Hello()\n  print(1)\nend\n");
        order_for(&mut f, "Lua_Code.j");
        assert_eq!(check(&f, Some(Lang::Jass)), Vec::new());
    }

    #[test]
    fn idents_follow_the_generator() {
        assert_eq!(ident("Melee Initialization"), "Melee_Initialization");
        assert_eq!(ident("Spawn! "), "Spawn_u");
        assert_eq!(ident("ä"), "__u");
        assert_eq!(init_trigs("function InitTrig_A takes nothing returns nothing\n  function   InitTrig_B()\nfunctionInitTrig_C\n"), ["A", "B"]);
    }
}
