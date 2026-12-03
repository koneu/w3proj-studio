//! The trigger tree into the layout's files.

use super::*;

// ---------------------------------------------------------------- tree → files

/// What a node is for keeping file names: folder, GUI, comment, script.
pub(super) fn kind_key(n: &Node) -> Option<(u8, Option<u32>, &str)> {
    match &n.kind {
        Kind::Folder { name, .. } => Some((0, n.id, name)),
        Kind::Trigger { t, .. } if t.ty == 16 => Some((2, n.id, &t.name)),
        Kind::Trigger { t, .. } if is_script(t) => Some((3, n.id, &t.name)),
        Kind::Trigger { t, .. } => Some((1, n.id, &t.name)),
        Kind::Var { .. } => None,
    }
}

pub(super) type Kept = HashMap<String, Vec<(u8, Option<u32>, String, String)>>;

/// The file names of a tree read from disk, per folder (below `map/triggers/`, "" the root): kind, id, name, file name.
pub(super) fn kept_names(tree: &Tree) -> Kept {
    let mut out: Kept = HashMap::new();
    for n in &tree.nodes {
        let (Some((kind, id, name)), Some(file)) = (kind_key(n), &n.file) else { continue };
        let (dir, file) = file.rsplit_once('/').unwrap_or(("", file));
        out.entry(dir.to_string()).or_default().push((kind, id, name.to_string(), file.to_string()));
    }
    out
}

pub(super) struct Writer<'a> {
    tree: &'a Tree,
    lang: Lang,
    children: HashMap<Option<usize>, Vec<usize>>,
    kept: Kept,
    out: BTreeMap<String, Vec<u8>>,
}

pub(super) fn object(pairs: Vec<(&str, Value)>) -> Map<String, Value> {
    pairs.into_iter().map(|(k, v)| (k.to_string(), v)).collect()
}

pub(super) fn line(m: Map<String, Value>) -> Vec<u8> {
    let mut s = Value::Object(m).to_string();
    s.push('\n');
    s.into_bytes()
}

/// A GUI trigger's JSON: one key per line; an ECA on one line unless it holds others (then one key per line too).
pub(super) fn layout(v: &Value, indent: &str, top: bool, out: &mut String) {
    let inner = format!("{indent}  ");
    let nests = |m: &Map<String, Value>| ["ecas", "children"].iter().any(|k| m.get(*k).and_then(Value::as_array).is_some_and(|a| !a.is_empty()));
    match v {
        Value::Object(m) if top || nests(m) => {
            out.push_str("{\n");
            for (i, (k, x)) in m.iter().enumerate() {
                out.push_str(&inner);
                out.push_str(&Value::String(k.clone()).to_string());
                out.push_str(": ");
                layout(x, &inner, false, out);
                out.push_str(if i + 1 < m.len() { ",\n" } else { "\n" });
            }
            out.push_str(indent);
            out.push('}');
        }
        Value::Array(a) if a.iter().any(Value::is_object) => {
            out.push_str("[\n");
            for (i, x) in a.iter().enumerate() {
                out.push_str(&inner);
                layout(x, &inner, false, out);
                out.push_str(if i + 1 < a.len() { ",\n" } else { "\n" });
            }
            out.push_str(indent);
            out.push(']');
        }
        _ => out.push_str(&v.to_string()),
    }
}

/// triggers.json: one key per line, an array one element per line.
pub(super) fn root_json(m: &Map<String, Value>) -> Vec<u8> {
    let mut out = String::from("{\n");
    for (i, (k, v)) in m.iter().enumerate() {
        out.push_str("  ");
        out.push_str(&Value::String(k.clone()).to_string());
        out.push_str(": ");
        match v {
            Value::Array(a) if !a.is_empty() => {
                out.push_str("[\n");
                for (j, x) in a.iter().enumerate() {
                    out.push_str("    ");
                    out.push_str(&x.to_string());
                    out.push_str(if j + 1 < a.len() { ",\n" } else { "\n" });
                }
                out.push_str("  ]");
            }
            _ => out.push_str(&v.to_string()),
        }
        out.push_str(if i + 1 < m.len() { ",\n" } else { "\n" });
    }
    out.push_str("}\n");
    out.into_bytes()
}

pub(super) fn ecas_value(ecas: &[Eca]) -> Value {
    serde_json::to_value(ecas).unwrap_or(Value::Array(Vec::new()))
}

impl Writer<'_> {
    fn put(&mut self, rel: String, bytes: Vec<u8>) {
        self.out.insert(format!("{PREFIX}{rel}"), bytes);
    }

    fn var_line(&self, var: &Var, node: bool) -> String {
        let v = &var.v;
        let mut m = object(vec![
            ("name", v.name.clone().into()),
            ("type", v.ty.clone().into()),
            ("isArray", v.is_array.into()),
            ("arraySize", v.array_size.into()),
            ("initialized", v.initialized.into()),
            ("initialValue", v.initial_value.clone().into()),
            ("unknown", v.unknown.into()),
        ]);
        if let Some(id) = var.id {
            m.insert("id".into(), id.into());
        }
        if self.tree.reforged && !node {
            m.insert("node".into(), false.into());
            if v.parent != -1 {
                m.insert("parent".into(), v.parent.into());
            }
        }
        Value::Object(m).to_string()
    }

    fn folder(&mut self, folder: Option<usize>, dir: &str) -> Result<()> {
        let tree = self.tree;
        let kids = self.children.get(&folder).cloned().unwrap_or_default();
        let at = |name: &str| if dir.is_empty() { name.to_string() } else { format!("{dir}/{name}") };
        let mut used: HashSet<String> = [ORDER, VARIABLES, CATEGORY].iter().map(|s| s.to_string()).collect();
        if folder.is_none() {
            used.insert(ROOT_JSON.into());
            used.extend(HEADERS.iter().map(|s| s.to_string()));
        }
        let mut stems: HashSet<String> = HashSet::new();
        let mut names: Vec<Option<String>> = vec![None; kids.len()];
        // An item keeps the file name it has on disk.
        if let Some(cands) = self.kept.get(dir) {
            let mut taken = vec![false; cands.len()];
            for (i, &k) in kids.iter().enumerate() {
                let Some(key) = kind_key(&tree.nodes[k]) else { continue };
                let found = cands.iter().enumerate().position(|(j, c)| !taken[j] && c.0 == key.0 && c.1 == key.1 && c.2 == key.2 && !used.contains(&c.3.to_lowercase()));
                if let Some(j) = found {
                    taken[j] = true;
                    let name = cands[j].3.clone();
                    used.insert(name.to_lowercase());
                    if key.0 != 0 {
                        stems.insert(stem_of(&name).to_lowercase());
                    }
                    names[i] = Some(name);
                }
            }
        }
        // The others get a slug, unique in the folder in any case, a file's stem whatever its extension.
        for (i, &k) in kids.iter().enumerate() {
            if names[i].is_some() {
                continue;
            }
            let (base, ext, file) = match &tree.nodes[k].kind {
                Kind::Folder { name, .. } => (slug(name, "folder"), "", false),
                Kind::Trigger { t, .. } if t.ty == 16 => (slug(&t.name, "comment"), ".comment.json", true),
                Kind::Trigger { t, .. } if is_script(t) => (slug(&t.name, if t.ty == 32 { "script" } else { "trigger" }), self.lang.ext(), true),
                Kind::Trigger { t, .. } => (slug(&t.name, "trigger"), ".gui.json", true),
                Kind::Var { .. } => continue,
            };
            for n in 1.. {
                let stem = if n == 1 { base.clone() } else { format!("{base}~{n}") };
                let name = format!("{stem}{ext}");
                let taken = used.contains(&name.to_lowercase()) || (file && stems.contains(&stem.to_lowercase()));
                if !taken {
                    used.insert(name.to_lowercase());
                    if file {
                        stems.insert(stem.to_lowercase());
                    }
                    names[i] = Some(name);
                    break;
                }
            }
        }
        let mut order: Vec<String> = Vec::new();
        let mut vars: Vec<String> = Vec::new();
        for (i, &k) in kids.iter().enumerate() {
            let node = &tree.nodes[k];
            let name = names[i].clone().unwrap_or_default();
            match &node.kind {
                Kind::Folder { ty, name: display, is_comment, expanded } => {
                    let mut m = object(vec![("type", (*ty).into())]);
                    if let Some(id) = node.id {
                        m.insert("id".into(), id.into());
                    }
                    m.insert("name".into(), display.clone().into());
                    m.insert("isComment".into(), (*is_comment).into());
                    if tree.reforged {
                        m.insert("expanded".into(), (*expanded).into());
                    }
                    self.put(format!("{}/{CATEGORY}", at(&name)), line(m));
                    order.push(name.clone());
                    self.folder(Some(k), &at(&name))?;
                }
                Kind::Trigger { t, text } => {
                    let mut m = object(vec![("type", t.ty.into())]);
                    if let Some(id) = node.id {
                        m.insert("id".into(), id.into());
                    }
                    m.insert("name".into(), t.name.clone().into());
                    m.insert("description".into(), t.description.clone().into());
                    let bytes = if t.ty == 16 {
                        m.insert("isComment".into(), t.is_comment.into());
                        if !t.enabled {
                            m.insert("enabled".into(), false.into());
                        }
                        for (key, on) in [("isCustom", t.is_custom), ("initiallyOff", t.initially_off), ("runOnInit", t.run_on_init)] {
                            if on {
                                m.insert(key.into(), true.into());
                            }
                        }
                        if !t.ecas.is_empty() {
                            m.insert("ecas".into(), ecas_value(&t.ecas));
                        }
                        line(m)
                    } else if is_script(t) {
                        if t.is_comment != 0 {
                            m.insert("isComment".into(), t.is_comment.into());
                        }
                        m.insert("enabled".into(), t.enabled.into());
                        m.insert("initiallyOff".into(), t.initially_off.into());
                        m.insert("runOnInit".into(), t.run_on_init.into());
                        if !t.is_custom {
                            m.insert("isCustom".into(), false.into());
                        }
                        if !t.ecas.is_empty() {
                            m.insert("ecas".into(), ecas_value(&t.ecas));
                        }
                        let text = text.as_deref().ok_or_else(|| bad(format!("{} has no text", tree.shown(k))))?;
                        with_frontmatter(&m, &text_file(text), Lang::of_file(&name) == Some(Lang::Lua))
                    } else {
                        m.insert("isComment".into(), t.is_comment.into());
                        m.insert("enabled".into(), t.enabled.into());
                        m.insert("initiallyOff".into(), t.initially_off.into());
                        m.insert("runOnInit".into(), t.run_on_init.into());
                        m.insert("ecas".into(), ecas_value(&t.ecas));
                        if let Some(text) = text {
                            m.insert("wctText".into(), text.clone().into());
                        }
                        let mut s = String::new();
                        layout(&Value::Object(m), "", true, &mut s);
                        s.push('\n');
                        s.into_bytes()
                    };
                    order.push(name.clone());
                    self.put(at(&name), bytes);
                }
                Kind::Var { name: var } => {
                    let v = tree.vars.iter().find(|v| &v.v.name == var).ok_or_else(|| bad(format!("{} names no variable", tree.shown(k))))?;
                    order.push(format!("${var}"));
                    vars.push(self.var_line(v, true));
                }
            }
        }
        if folder.is_none() {
            for v in tree.vars.iter().filter(|v| !v.node) {
                vars.push(self.var_line(v, false));
            }
        }
        if !order.is_empty() {
            self.put(at(ORDER), (order.join("\n") + "\n").into_bytes());
        }
        if !vars.is_empty() {
            self.put(at(VARIABLES), (vars.join("\n") + "\n").into_bytes());
        }
        Ok(())
    }
}

/// The files of `map/triggers/` for a tree (keys relative to `map/`). `lang`: the map's language (the header's name,
/// new script files' extension); `existing`: the tree as on disk, whose items keep their file names.
pub fn to_files(tree: &Tree, lang: Lang, existing: Option<&Tree>) -> Result<BTreeMap<String, Vec<u8>>> {
    let mut children: HashMap<Option<usize>, Vec<usize>> = HashMap::new();
    for (i, n) in tree.nodes.iter().enumerate() {
        children.entry(n.parent).or_default().push(i);
    }
    let mut w = Writer { tree, lang, children, kept: existing.map(kept_names).unwrap_or_default(), out: BTreeMap::new() };
    let mut m = object(vec![
        ("format", FORMAT.into()),
        ("reforged", tree.reforged.into()),
        ("version", tree.version.into()),
        ("unknown", tree.unknown.into()),
        ("wctVersion", tree.wct_version.into()),
        ("wctComment", tree.wct_comment.clone().into()),
    ]);
    if tree.wct_reforged != tree.reforged {
        m.insert("wctReforged".into(), tree.wct_reforged.into());
    }
    if let Some(r) = &tree.root {
        let mut o = Map::new();
        if let Some(id) = r.id {
            o.insert("id".into(), id.into());
        }
        o.insert("name".into(), r.name.clone().into());
        o.insert("isComment".into(), r.is_comment.into());
        o.insert("expanded".into(), r.expanded.into());
        m.insert("root".into(), Value::Object(o));
    }
    m.insert("script".into(), tree.script.as_str().into());
    if let Some(c) = &tree.counts {
        m.insert("counts".into(), serde_json::to_value(c).map_err(|e| bad(e.to_string()))?);
    }
    if let Some(o) = &tree.variable_order {
        m.insert("variableOrder".into(), o.clone().into());
    }
    // Always there, `{}` when empty: a missing key means a project from before the record (`Tree::imported_twice`).
    m.insert(TWICE_KEY.into(), tree.kept_twice().to_value());
    w.put(ROOT_JSON.into(), root_json(&m));
    if let Some(Some(h)) = &tree.header {
        w.put(format!("header{}", lang.ext()), text_file(h));
    }
    w.folder(None, "")?;
    Ok(w.out)
}
