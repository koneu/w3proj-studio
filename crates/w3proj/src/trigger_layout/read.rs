//! The layout's files into the trigger tree.

use super::*;

// ---------------------------------------------------------------- files → tree

/// A JSON object's fields, checked against the keys a file may have.
pub(super) struct Obj<'a> {
    m: &'a Map<String, Value>,
    at: String,
}

impl<'a> Obj<'a> {
    pub(super) fn new(v: &'a Value, at: String, allowed: &[&str]) -> Result<Obj<'a>> {
        let m = v.as_object().ok_or_else(|| bad(format!("{at}: not a JSON object")))?;
        Obj::of(m, at, allowed)
    }

    fn of(m: &'a Map<String, Value>, at: String, allowed: &[&str]) -> Result<Obj<'a>> {
        if let Some(k) = m.keys().find(|k| !allowed.contains(&k.as_str())) {
            return Err(bad(format!("{at}: unknown field \"{k}\" (known: {})", allowed.join(", "))));
        }
        Ok(Obj { m, at })
    }

    pub(super) fn get(&self, k: &str) -> Option<&'a Value> {
        self.m.get(k).filter(|v| !v.is_null())
    }

    fn u32(&self, k: &str) -> Result<Option<u32>> {
        self.get(k)
            .map(|v| v.as_u64().filter(|n| *n <= u32::MAX as u64).map(|n| n as u32).ok_or_else(|| bad(format!("{}: \"{k}\" must be a whole number from 0 to {}", self.at, u32::MAX))))
            .transpose()
    }

    fn i32(&self, k: &str) -> Result<Option<i32>> {
        self.get(k)
            .map(|v| v.as_i64().and_then(|n| i32::try_from(n).ok()).ok_or_else(|| bad(format!("{}: \"{k}\" must be a whole number", self.at))))
            .transpose()
    }

    fn bool(&self, k: &str) -> Result<Option<bool>> {
        self.get(k).map(|v| v.as_bool().ok_or_else(|| bad(format!("{}: \"{k}\" must be true or false", self.at)))).transpose()
    }

    fn str(&self, k: &str) -> Result<Option<String>> {
        self.get(k).map(|v| v.as_str().map(str::to_string).ok_or_else(|| bad(format!("{}: \"{k}\" must be a string", self.at)))).transpose()
    }

    fn need_str(&self, k: &str) -> Result<String> {
        self.str(k)?.ok_or_else(|| bad(format!("{}: \"{k}\" is missing", self.at)))
    }

    fn ecas(&self) -> Result<Vec<Eca>> {
        match self.get("ecas") {
            Some(e) => serde_json::from_value(e.clone()).map_err(|e| bad(format!("{}: \"ecas\": {e}", self.at))),
            None => Ok(Vec::new()),
        }
    }
}

/// A file's JSON; a key twice in one object (a merge that kept both sides' lines) is an error too.
pub(super) fn parse_json(bytes: &[u8], at: &str) -> Result<Value> {
    crate::json::strict_json_at(bytes).map_err(|e| bad(format!("{at}:{}: {e}", e.line())))
}

pub(super) const TRIGGER_KEYS: [&str; 10] = ["type", "id", "name", "description", "isComment", "enabled", "isCustom", "initiallyOff", "runOnInit", "ecas"];

/// What reading the files found worth a warning (`from_files_noted`); Display gives the line `from_files` warns with.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Note {
    pub kind: NoteKind,
    /// The file, relative to `map/` (`triggers/…`).
    pub file: String,
    /// Its line, from 1.
    pub line: Option<usize>,
    pub message: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NoteKind {
    /// An order.txt entry that names nothing there.
    OrderMissing,
    /// An order.txt entry listed a second time.
    OrderTwice,
    /// An order.txt `$name` entry for a variable its folder's variables.json doesn't have.
    OrderNotVariable,
    /// A variable defined a second time, alike (one is kept).
    VariableTwice,
    /// A variable placed in two folders' order.txt.
    VariablePlacedTwice,
}

impl std::fmt::Display for Note {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self.line {
            Some(l) => write!(f, "map/{}:{l}: {}", self.file, self.message),
            None => write!(f, "map/{}: {}", self.file, self.message),
        }
    }
}

pub(super) struct Reader<'a> {
    files: BTreeMap<&'a str, &'a [u8]>,
    /// Folder (below `map/triggers/`, "" the root) → its files and sub-folders.
    dirs: BTreeMap<String, (BTreeSet<String>, BTreeSet<String>)>,
    classic: bool,
    nodes: Vec<Node>,
    vars: Vec<Var>,
    /// Name → index in `vars`, and the file that defines it.
    var_at: HashMap<String, (usize, String)>,
    warnings: Vec<Note>,
}

/// Keys a variables.json line may have.
pub(super) const VARIABLE_KEYS: [&str; 10] = ["name", "type", "isArray", "arraySize", "initialized", "initialValue", "unknown", "id", "node", "parent"];

/// One line of a variables.json (`at`: file and line, for messages): the variable, its id (none in a Classic map) and
/// whether it asks for a node in the tree.
pub(crate) fn parse_variable_line(l: &str, at: &str, classic: bool) -> Result<(Variable, Option<u32>, bool)> {
    let value = crate::json::strict_json(l.as_bytes()).map_err(|e| bad(format!("{at}: {e}")))?;
    let o = Obj::new(&value, at.to_string(), &VARIABLE_KEYS)?;
    let name = o.need_str("name")?;
    check_var_name(&name).map_err(|m| bad(format!("{at}: {m}")))?;
    let v = Variable {
        name,
        ty: o.need_str("type")?,
        unknown: o.u32("unknown")?.unwrap_or(1),
        is_array: o.bool("isArray")?.unwrap_or(false),
        array_size: o.u32("arraySize")?.unwrap_or(1),
        initialized: o.bool("initialized")?.unwrap_or(false),
        initial_value: o.str("initialValue")?.unwrap_or_default(),
        id: 0,
        parent: o.i32("parent")?.unwrap_or(-1),
    };
    let node = !classic && o.bool("node")?.unwrap_or(true);
    let id = if classic { None } else { o.u32("id")? };
    Ok((v, id, node))
}

/// Whether two definitions of a variable are the same (type, array, size, initial value).
pub(crate) fn same_variable(a: &Variable, b: &Variable) -> bool {
    a.ty == b.ty && a.is_array == b.is_array && a.array_size == b.array_size && a.initialized == b.initialized && a.initial_value == b.initial_value
}

/// A folder's `_category.json` (`shown`: its path for messages): type, id, name, isComment, expanded.
pub(crate) fn parse_category(bytes: &[u8], shown: &str) -> Result<(u32, Option<u32>, String, u32, u32)> {
    let v = parse_json(bytes, shown)?;
    let o = Obj::new(&v, shown.to_string(), &["type", "id", "name", "isComment", "expanded"])?;
    let ty = o.u32("type")?.unwrap_or(4);
    if ty != 2 && ty != 4 {
        return Err(bad(format!("{shown}: a folder is a category (type 4) or library (type 2), not type {ty}")));
    }
    Ok((ty, o.u32("id")?, o.need_str("name")?, o.u32("isComment")?.unwrap_or(0), o.u32("expanded")?.unwrap_or(1)))
}

pub(super) enum Entry {
    Dir(String),
    File(String),
    Var(String),
}

impl Reader<'_> {
    fn shown(path: &str) -> String {
        format!("map/{PREFIX}{path}")
    }

    /// The variables of a folder's variables.json, those that are kept (an identical one defined before is dropped):
    /// name and whether the line asks for a node.
    fn variables(&mut self, path: &str) -> Result<Vec<(String, bool)>> {
        let Some(bytes) = self.files.get(path).copied() else { return Ok(Vec::new()) };
        let text = std::str::from_utf8(bytes).map_err(|_| bad(format!("{} isn't UTF-8 text", Reader::shown(path))))?;
        let mut out = Vec::new();
        for (ln, l) in text.split('\n').enumerate() {
            let l = l.strip_suffix('\r').unwrap_or(l);
            if l.trim().is_empty() {
                continue;
            }
            let at = format!("{}:{}", Reader::shown(path), ln + 1);
            let (v, id, node) = parse_variable_line(l, &at, self.classic)?;
            let name = v.name.clone();
            if let Some((k, first)) = self.var_at.get(&name) {
                if !same_variable(&self.vars[*k].v, &v) {
                    return Err(bad(format!("{at}: the variable {name} is also defined in {first}, differently")));
                }
                self.warnings.push(Note {
                    kind: NoteKind::VariableTwice,
                    file: format!("{PREFIX}{path}"),
                    line: Some(ln + 1),
                    message: format!("the variable {name} is also defined in {first}; one is kept"),
                });
                out.push((name, false));
                continue;
            }
            self.var_at.insert(name.clone(), (self.vars.len(), at));
            self.vars.push(Var { v, id, node: false });
            out.push((name, node));
        }
        Ok(out)
    }

    fn folder(&mut self, dir: &str, folder: Option<usize>) -> Result<()> {
        if !dir.is_empty() && dir.split('/').count() > MAX_DEPTH {
            return Err(bad(format!("map/{PREFIX}{dir}: categories nested more than {MAX_DEPTH} deep")));
        }
        let (files, subdirs) = self.dirs.get(dir).cloned().unwrap_or_default();
        let at = |name: &str| if dir.is_empty() { name.to_string() } else { format!("{dir}/{name}") };
        let root = dir.is_empty();
        let own = |n: &str| n == ORDER || n == VARIABLES || (!root && n == CATEGORY) || (root && (n == ROOT_JSON || HEADERS.contains(&n)));
        let here = self.variables(&at(VARIABLES))?;
        let mut entries: Vec<Entry> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        if let Some(bytes) = self.files.get(at(ORDER).as_str()).copied() {
            let file = format!("{PREFIX}{}", at(ORDER));
            let mut note = |kind: NoteKind, ln: usize, message: String| self.warnings.push(Note { kind, file: file.clone(), line: Some(ln + 1), message });
            for (ln, l) in String::from_utf8_lossy(bytes).split('\n').enumerate() {
                let l = l.strip_suffix('\r').unwrap_or(l);
                if l.is_empty() {
                    continue;
                }
                if !seen.insert(l.to_string()) {
                    note(NoteKind::OrderTwice, ln, format!("{l} is listed twice"));
                    continue;
                }
                if let Some(v) = l.strip_prefix('$') {
                    if here.iter().any(|(n, _)| n == v) {
                        entries.push(Entry::Var(v.to_string()));
                    } else {
                        note(NoteKind::OrderNotVariable, ln, format!("{l} isn't a variable of {}", Reader::shown(&at(VARIABLES))));
                    }
                } else if subdirs.contains(l) {
                    entries.push(Entry::Dir(l.to_string()));
                } else if files.contains(l) && !own(l) {
                    entries.push(Entry::File(l.to_string()));
                } else {
                    note(NoteKind::OrderMissing, ln, format!("{l} isn't there"));
                }
            }
        }
        // What order.txt doesn't list comes after what it does, alphabetically.
        let mut rest: Vec<(bool, &String)> = subdirs.iter().filter(|d| !seen.contains(*d)).map(|d| (true, d)).collect();
        rest.extend(files.iter().filter(|f| !own(f) && !seen.contains(*f)).map(|f| (false, f)));
        rest.sort_by(|a, b| (a.1.to_lowercase(), a.1).cmp(&(b.1.to_lowercase(), b.1)));
        entries.extend(rest.into_iter().map(|(dir, n)| if dir { Entry::Dir(n.clone()) } else { Entry::File(n.clone()) }));
        for (n, node) in &here {
            if *node && !seen.contains(&format!("${n}")) {
                entries.push(Entry::Var(n.clone()));
            }
        }
        for e in entries {
            let idx = self.nodes.len();
            match e {
                Entry::Dir(name) => {
                    let path = at(&name);
                    let cat_path = format!("{path}/{CATEGORY}");
                    let (ty, id, display, is_comment, expanded) = match self.files.get(cat_path.as_str()).copied() {
                        Some(bytes) => parse_category(bytes, &Reader::shown(&cat_path))?,
                        None => (4, None, name.clone(), 0, 1),
                    };
                    self.nodes.push(Node { parent: folder, id, kind: Kind::Folder { ty, name: display, is_comment, expanded }, file: Some(path.clone()) });
                    self.folder(&path, Some(idx))?;
                }
                Entry::File(name) => {
                    let path = at(&name);
                    let (id, t, text) = self.item(&path)?;
                    self.nodes.push(Node { parent: folder, id, kind: Kind::Trigger { t, text }, file: Some(path) });
                }
                Entry::Var(name) => {
                    let k = self.var_at[&name].0;
                    if self.vars[k].node {
                        self.warnings.push(Note {
                            kind: NoteKind::VariablePlacedTwice,
                            file: format!("{PREFIX}{}", at(ORDER)),
                            line: None,
                            message: format!("the variable {name} is placed in another folder already"),
                        });
                        continue;
                    }
                    self.vars[k].node = true;
                    self.nodes.push(Node { parent: folder, id: self.vars[k].id, kind: Kind::Var { name }, file: None });
                }
            }
        }
        Ok(())
    }

    fn item(&mut self, path: &str) -> Result<(Option<u32>, Trigger, Option<String>)> {
        read_item(path, self.files[path], self.classic)
    }
}

/// A trigger file (`path` below `map/triggers/`): its id, the trigger (id and parent unused) and its text.
pub(crate) fn read_item(path: &str, bytes: &[u8], classic: bool) -> Result<(Option<u32>, Trigger, Option<String>)> {
    {
        let shown = Reader::shown(path);
        let lower = path.to_ascii_lowercase();
        let blank = |ty: u32, name: String| Trigger {
            ty,
            name,
            description: String::new(),
            is_comment: 0,
            id: 0,
            enabled: true,
            is_custom: false,
            initially_off: false,
            run_on_init: false,
            parent: 0,
            ecas: Vec::new(),
        };
        if lower.ends_with(".gui.json") || lower.ends_with(".comment.json") {
            let gui = lower.ends_with(".gui.json");
            let v = parse_json(bytes, &shown)?;
            let mut keys = TRIGGER_KEYS.to_vec();
            if gui {
                keys.retain(|k| *k != "isCustom");
                keys.push("wctText");
            }
            let o = Obj::new(&v, shown.clone(), &keys)?;
            let want = if gui { 8 } else { 16 };
            let ty = o.u32("type")?.unwrap_or(want);
            if ty != want {
                return Err(bad(format!("{shown}: a .{} file is type {want}, not {ty}", if gui { "gui.json" } else { "comment.json" })));
            }
            let mut t = blank(ty, o.need_str("name")?);
            t.description = o.str("description")?.unwrap_or_default();
            t.is_comment = o.u32("isComment")?.unwrap_or(if gui { 0 } else { 1 });
            t.enabled = o.bool("enabled")?.unwrap_or(true);
            t.is_custom = o.bool("isCustom")?.unwrap_or(false);
            t.initially_off = o.bool("initiallyOff")?.unwrap_or(false);
            t.run_on_init = o.bool("runOnInit")?.unwrap_or(false);
            t.ecas = o.ecas()?;
            let text = if gui { o.str("wctText")? } else { None };
            return Ok((o.u32("id")?, t, text));
        }
        let Some(lang) = Lang::of_file(path) else {
            return Err(bad(format!("{shown} isn't a file of the trigger layout (.gui.json, .comment.json, .j, .vjass or .lua)")));
        };
        let (meta, body) = split_frontmatter(bytes, lang == Lang::Lua).map_err(|m| bad(format!("{shown}:1: {m}")))?;
        let text = file_text(&body);
        let Some(meta) = meta else {
            // Made outside Studio: a custom-text trigger if it defines InitTrig_<its name>, else a script item.
            let file = path.rsplit('/').next().unwrap_or(path);
            let name = stem_of(file).to_string();
            let ty = if classic || defines_init_trig(&text, &name) { 8 } else { 32 };
            let mut t = blank(ty, name);
            t.is_custom = true;
            return Ok((None, t, Some(text)));
        };
        let o = Obj::of(&meta, format!("{shown}:1"), &TRIGGER_KEYS)?;
        let ty = o.u32("type")?.ok_or_else(|| bad(format!("{shown}:1: the frontmatter has no \"type\"")))?;
        if ty != 8 && ty != 32 {
            return Err(bad(format!("{shown}:1: a script file is a custom-text trigger (type 8) or script item (type 32), not type {ty}")));
        }
        let mut t = blank(ty, o.need_str("name")?);
        t.description = o.str("description")?.unwrap_or_default();
        t.is_comment = o.u32("isComment")?.unwrap_or(0);
        t.enabled = o.bool("enabled")?.unwrap_or(true);
        t.is_custom = o.bool("isCustom")?.unwrap_or(true);
        t.initially_off = o.bool("initiallyOff")?.unwrap_or(false);
        t.run_on_init = o.bool("runOnInit")?.unwrap_or(false);
        t.ecas = o.ecas()?;
        if ty == 8 && !t.is_custom {
            return Err(bad(format!("{shown}:1: a script file's trigger is a custom text (\"isCustom\" can't be false for type 8)")));
        }
        Ok((o.u32("id")?, t, Some(text)))
    }
}

/// The tree in project files (keys relative to `map/`; those outside `map/triggers/` aren't looked at), and what is
/// worth a warning (order.txt entries that aren't there, a variable defined twice alike). Errs, naming the file (and
/// line), on a file that can't be read: never a half-read tree.
pub fn from_files(files: &BTreeMap<String, Vec<u8>>) -> Result<(Tree, Vec<String>)> {
    let (tree, notes) = from_files_noted(files)?;
    Ok((tree, notes.iter().map(Note::to_string).collect()))
}

/// `from_files`, with the warnings as notes (kind, file, line): Check Trigger Tree (`crate::trigger_check`) tells them
/// apart and offers fixes.
pub fn from_files_noted(files: &BTreeMap<String, Vec<u8>>) -> Result<(Tree, Vec<Note>)> {
    let ours: BTreeMap<&str, &[u8]> = files.iter().filter_map(|(k, v)| Some((k.strip_prefix(PREFIX)?, v.as_slice()))).collect();
    let root_bytes = ours.get(ROOT_JSON).ok_or_else(|| bad(format!("map/{ROOT_FILE} is missing")))?;
    let shown = format!("map/{ROOT_FILE}");
    let v = parse_json(root_bytes, &shown)?;
    let format = v.get("format").and_then(Value::as_str).ok_or_else(|| bad(format!("{shown}: \"format\" is missing")))?;
    let major = format.strip_prefix(FORMAT_NAME).and_then(|r| r.split('.').next()).and_then(|m| m.parse::<u64>().ok());
    match major {
        Some(FORMAT_MAJOR) => {}
        Some(m) if m > FORMAT_MAJOR => {
            return Err(bad(format!("{shown} is in the format {format}, made by a newer W3Proj Studio; this one reads {FORMAT}: update it")))
        }
        _ => return Err(bad(format!("{shown}: \"format\" is {format:?}, not {FORMAT}"))),
    }
    let o = Obj::new(&v, shown.clone(), &["format", "reforged", "version", "unknown", "wctVersion", "wctComment", "wctReforged", "root", "script", "counts", "variableOrder", "importedTwice"])?;
    let reforged = o.bool("reforged")?.ok_or_else(|| bad(format!("{shown}: \"reforged\" is missing")))?;
    let version = o.u32("version")?.ok_or_else(|| bad(format!("{shown}: \"version\" is missing")))?;
    let wct_version = o.u32("wctVersion")?.ok_or_else(|| bad(format!("{shown}: \"wctVersion\" is missing")))?;
    let wct_reforged = o.bool("wctReforged")?.unwrap_or(reforged);
    let script = match o.str("script")? {
        Some(s) => ScriptMode::parse(&s).ok_or_else(|| bad(format!("{shown}: \"script\" is \"generated\" or \"kept\", not {s:?}")))?,
        None => ScriptMode::Kept,
    };
    let root = match o.get("root") {
        Some(r) => {
            let at = format!("{shown}: \"root\"");
            let ro = Obj::new(r, at, &["id", "name", "isComment", "expanded"])?;
            Some(Root { id: ro.u32("id")?, name: ro.need_str("name")?, is_comment: ro.u32("isComment")?.unwrap_or(0), expanded: ro.u32("expanded")?.unwrap_or(1) })
        }
        None => None,
    };
    let counts = match o.get("counts") {
        Some(c) => Some(serde_json::from_value::<Vec<Count>>(c.clone()).map_err(|e| bad(format!("{shown}: \"counts\": {e}")))?),
        None => None,
    };
    let variable_order = match o.get("variableOrder") {
        Some(c) => Some(serde_json::from_value::<Vec<String>>(c.clone()).map_err(|e| bad(format!("{shown}: \"variableOrder\": {e}")))?),
        None => None,
    };
    let imported_twice = match o.get(TWICE_KEY) {
        Some(t) => Some(Twice::parse(t, &shown)?),
        None => None,
    };
    // The header: header.j or header.lua; none: no text.
    let headers: Vec<&str> = HEADERS.iter().copied().filter(|h| ours.contains_key(h)).collect();
    if headers.len() > 1 {
        return Err(bad(format!("map/{PREFIX}header.j and map/{PREFIX}header.lua are both there: a map has one custom script header")));
    }
    let header_slot = wct_reforged || wct_version >= 1;
    let header_file = headers.first().map(|h| h.to_string());
    if !header_slot && header_file.is_some() {
        return Err(bad(format!("map/{PREFIX}{}: war3map.wct version {wct_version} has no custom script header", headers[0])));
    }
    let header = header_slot.then(|| header_file.as_ref().map(|h| file_text(ours[h.as_str()])));
    let mut dirs: BTreeMap<String, (BTreeSet<String>, BTreeSet<String>)> = BTreeMap::new();
    dirs.entry(String::new()).or_default();
    for path in ours.keys() {
        let parts: Vec<&str> = path.split('/').collect();
        for d in 0..parts.len() {
            let dir = parts[..d].join("/");
            let e = dirs.entry(dir).or_default();
            if d + 1 == parts.len() {
                e.0.insert(parts[d].to_string());
            } else {
                e.1.insert(parts[d].to_string());
            }
        }
    }
    let mut r = Reader { files: ours, dirs, classic: !reforged, nodes: Vec::new(), vars: Vec::new(), var_at: HashMap::new(), warnings: Vec::new() };
    r.folder("", None)?;
    let tree = Tree {
        reforged,
        version,
        unknown: o.u32("unknown")?.unwrap_or(2),
        wct_reforged,
        wct_version,
        wct_comment: o.str("wctComment")?.unwrap_or_default(),
        header,
        header_file,
        root,
        counts,
        variable_order,
        imported_twice,
        script,
        nodes: r.nodes,
        vars: r.vars,
    };
    Ok((tree, r.warnings))
}

/// Errs on a script file (or the header) in the other language than the map's: never compiled as it is.
pub fn check_language(tree: &Tree, lang: Lang) -> Result<()> {
    let files = tree.header_file.iter().chain(tree.nodes.iter().filter(|n| matches!(&n.kind, Kind::Trigger { t, .. } if is_script(t))).filter_map(|n| n.file.as_ref()));
    for f in files {
        if let Some(l) = Lang::of_file(f).filter(|l| *l != lang) {
            return Err(bad(format!(
                "map/{PREFIX}{f}:1: a {} file in a {} map (war3map.w3i scriptType {}); custom texts aren't translated: rewrite it as a {} file",
                l.name(),
                lang.name(),
                u8::from(lang == Lang::Lua),
                lang.ext()
            )));
        }
    }
    Ok(())
}
