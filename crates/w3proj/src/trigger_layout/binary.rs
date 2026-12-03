//! The trigger tree from war3map.wtg and war3map.wct, and back.

use super::*;

// ---------------------------------------------------------------- binary → tree

/// The tree of a decoded war3map.wtg and war3map.wct (an import: every item keeps its id). Errs with the reason when
/// the layout can't hold them (then unpack keeps both files raw).
pub fn from_binary(tf: &TriggerFile, w: &Wct) -> Result<Tree> {
    let no = |m: String| bad(format!("the triggers can't go into map/{DIR}/: {m}"));
    let mut items: &[Item] = &tf.items;
    let root = if tf.reforged {
        match items.first() {
            Some(Item::Category(c)) if c.ty == 1 => {
                if c.parent != -1 {
                    return Err(no(format!("the map item has the parent {}", c.parent)));
                }
                items = &items[1..];
                Some(Root { id: Some(c.id), name: c.name.clone(), is_comment: c.is_comment, expanded: c.expanded })
            }
            _ => return Err(no("war3map.wtg's first item isn't the map item".into())),
        }
    } else {
        None
    };
    let slots = items.iter().filter(|i| matches!(i, Item::Trigger(t) if has_slot(t.ty))).count();
    if w.texts.len() != slots {
        return Err(no(format!("war3map.wct has {} texts for {slots} triggers with a text slot", w.texts.len())));
    }
    let mut var_index: HashMap<&str, usize> = HashMap::new();
    for (k, v) in tf.variables.iter().enumerate() {
        check_var_name(&v.name).map_err(no)?;
        if var_index.insert(&v.name, k).is_some() {
            return Err(no(format!("two variables are named {}", v.name)));
        }
    }
    let mut texts = w.texts.iter();
    let mut take_text = |t: &Trigger| -> Result<Option<String>> {
        if !has_slot(t.ty) {
            return Ok(None);
        }
        let text = texts.next().cloned().flatten();
        if is_script(t) && text.is_none() {
            return Err(no(format!("\"{}\" is a custom text with no text in war3map.wct", t.name)));
        }
        Ok(text)
    };
    let mut nodes: Vec<Node> = Vec::new();
    let mut var_node: Vec<bool> = vec![false; tf.variables.len()];
    if tf.reforged {
        let root_id = root.as_ref().and_then(|r| r.id).map_or(-1, |id| id as i32);
        // Folders open on the way down: an item's parent is the nearest of them with its id (a preorder).
        let mut open: Vec<(i32, usize)> = Vec::new();
        for it in items {
            let p = item_parent(it);
            while open.last().is_some_and(|(id, _)| *id != p) {
                open.pop();
            }
            let (folder, want) = match open.last() {
                Some(&(id, idx)) => (Some(idx), id),
                None => (None, root_id),
            };
            if p != want {
                return Err(no(format!("\"{}\" isn't in a folder before it (its parent is {p})", item_name(it))));
            }
            let idx = nodes.len();
            match it {
                Item::Category(c) => {
                    if c.ty == 1 {
                        return Err(no("war3map.wtg has a second map item".into()));
                    }
                    nodes.push(Node { parent: folder, id: Some(c.id), kind: Kind::Folder { ty: c.ty, name: c.name.clone(), is_comment: c.is_comment, expanded: c.expanded }, file: None });
                    open.push((c.id as i32, idx));
                    if open.len() > MAX_DEPTH {
                        return Err(no(format!("\"{}\" is nested more than {MAX_DEPTH} categories deep", c.name)));
                    }
                }
                Item::Trigger(t) => {
                    let text = take_text(t)?;
                    nodes.push(Node { parent: folder, id: Some(t.id), kind: Kind::Trigger { t: t.clone(), text }, file: None });
                }
                Item::Element(e) => {
                    let k = *var_index.get(e.name.as_str()).ok_or_else(|| no(format!("the variable node \"{}\" has no variable", e.name)))?;
                    let v = &tf.variables[k];
                    if v.id != e.id || v.parent != e.parent {
                        return Err(no(format!("the variable {} and its node have different ids or parents", e.name)));
                    }
                    if std::mem::replace(&mut var_node[k], true) {
                        return Err(no(format!("the variable {} has two nodes", e.name)));
                    }
                    nodes.push(Node { parent: folder, id: Some(e.id), kind: Kind::Var { name: e.name.clone() }, file: None });
                }
            }
        }
    } else {
        // Classic: the categories, then the triggers, each naming its category by id.
        let mut cats: Vec<&Category> = Vec::new();
        let mut first: HashMap<i32, usize> = HashMap::new();
        let mut in_cat: Vec<Vec<(&Trigger, Option<String>)>> = Vec::new();
        for it in items {
            match it {
                Item::Category(c) => {
                    if c.ty != 4 || c.parent != -1 || c.expanded != 1 {
                        return Err(no(format!("the Classic category \"{}\" isn't a plain one", c.name)));
                    }
                    first.entry(c.id as i32).or_insert(cats.len());
                    cats.push(c);
                    in_cat.push(Vec::new());
                }
                Item::Trigger(t) => {
                    if t.ty != 8 {
                        return Err(no(format!("the Classic item \"{}\" has the type {}", t.name, t.ty)));
                    }
                    let text = take_text(t)?;
                    let at = *first.get(&t.parent).ok_or_else(|| no(format!("the Classic trigger \"{}\" is in no category", t.name)))?;
                    in_cat[at].push((t, text));
                }
                Item::Element(e) => return Err(no(format!("the Classic map has a variable node {}", e.name))),
            }
        }
        for (c, triggers) in cats.into_iter().zip(in_cat) {
            let folder = nodes.len();
            nodes.push(Node { parent: None, id: Some(c.id), kind: Kind::Folder { ty: 4, name: c.name.clone(), is_comment: c.is_comment, expanded: 1 }, file: None });
            for (t, text) in triggers {
                nodes.push(Node { parent: Some(folder), id: None, kind: Kind::Trigger { t: t.clone(), text }, file: None });
            }
        }
    }
    let vars: Vec<Var> = tf
        .variables
        .iter()
        .zip(&var_node)
        .map(|(v, node)| Var { v: v.clone(), id: tf.reforged.then_some(v.id), node: *node })
        .collect();
    let mut tree = Tree {
        reforged: tf.reforged,
        version: tf.version,
        unknown: tf.unknown,
        wct_reforged: w.reforged,
        wct_version: w.version,
        wct_comment: w.comment.clone(),
        header: w.header.clone(),
        header_file: None,
        root,
        counts: tf.reforged.then(|| tf.counts.clone()),
        variable_order: None,
        imported_twice: None,
        script: ScriptMode::Kept,
        nodes,
        vars,
    };
    let table: Vec<String> = tf.variables.iter().map(|v| v.name.clone()).collect();
    if tree.tree_order() != table {
        tree.variable_order = Some(table);
    }
    tree.imported_twice = Some(tree.held_twice());
    Ok(tree)
}

impl Tree {
    /// The stored ids it holds more than once, per group (`Twice`).
    pub fn held_twice(&self) -> Twice {
        let mut seen = [BTreeSet::new(), BTreeSet::new(), BTreeSet::new()];
        let mut out = Twice::default();
        let mut note = |g: usize, id: u32, out: &mut Twice| {
            if !seen[g].insert(id) {
                out.groups_mut()[g].insert(id);
            }
        };
        for n in &self.nodes {
            match (&n.kind, n.id) {
                (Kind::Folder { .. }, Some(id)) => note(0, id, &mut out),
                (Kind::Trigger { .. }, Some(id)) => note(1, id, &mut out),
                _ => {}
            }
        }
        for v in &self.vars {
            if let Some(id) = v.id {
                note(2, id, &mut out);
            }
        }
        out
    }

    /// The ids whose duplicates count as the import's: the `importedTwice` list; without one (a project from before
    /// the record), every id it holds twice now.
    pub fn listed_twice(&self) -> Twice {
        match &self.imported_twice {
            Some(t) => t.clone(),
            None => self.held_twice(),
        }
    }

    /// The listed ids it still holds more than once: what `triggers.json` keeps (a list never gains one, but a project
    /// without one gets its present duplicates recorded).
    pub fn kept_twice(&self) -> Twice {
        self.listed_twice().and(&self.held_twice())
    }

    /// The variable table in tree order: variables in the order of their nodes, then those without one as listed.
    pub fn tree_order(&self) -> Vec<String> {
        let mut out: Vec<String> = self.nodes.iter().filter_map(|n| if let Kind::Var { name } = &n.kind { Some(name.clone()) } else { None }).collect();
        let placed: HashSet<&str> = out.iter().map(String::as_str).collect();
        let rest: Vec<String> = self.vars.iter().filter(|v| !placed.contains(v.v.name.as_str())).map(|v| v.v.name.clone()).collect();
        out.extend(rest);
        out
    }

    /// The language its files are in (a `.lua` header or script file: Lua), for writing them again.
    pub fn lang_hint(&self) -> Lang {
        let files = self.header_file.iter().chain(self.nodes.iter().filter_map(|n| n.file.as_ref()));
        for f in files {
            if Lang::of_file(f) == Some(Lang::Lua) {
                return Lang::Lua;
            }
        }
        Lang::Jass
    }

    pub(super) fn shown(&self, node: usize) -> String {
        match &self.nodes[node].file {
            Some(f) => format!("map/{PREFIX}{f}"),
            None => match &self.nodes[node].kind {
                Kind::Folder { name, .. } => format!("the folder \"{name}\""),
                Kind::Trigger { t, .. } => format!("\"{}\"", t.name),
                Kind::Var { name } => format!("the variable node {name}"),
            },
        }
    }
}

// ---------------------------------------------------------------- tree → binary

/// war3map.wtg and war3map.wct of a tree, and what is worth a warning. Items without an id get free ones (Reforged:
/// from the type's counter up, past the ids in use; a counter is raised only for ids given out here). Errs on what the
/// map can't hold: a Classic map has no nested folders, library folders, comments, script items or variable nodes,
/// and keeps every trigger in a category.
pub fn to_binary(tree: &Tree) -> Result<(TriggerFile, Wct, Vec<String>)> {
    check_strings(tree)?;
    let mut warnings = Vec::new();
    let classic = !tree.reforged;
    if classic {
        let refuse = |what: String| bad(format!("{what}: a Classic map (war3map.wtg version {}) can't hold that", tree.version));
        if tree.root.is_some() {
            return Err(refuse(format!("map/{ROOT_FILE} has a map item (\"root\")")));
        }
        for (i, n) in tree.nodes.iter().enumerate() {
            match &n.kind {
                Kind::Folder { .. } if n.parent.is_some() => return Err(refuse(format!("{} is a folder inside a folder", tree.shown(i)))),
                Kind::Folder { ty, .. } if *ty != 4 => return Err(refuse(format!("{} is a library folder (type {ty})", tree.shown(i)))),
                Kind::Trigger { t, .. } if t.ty != 8 => {
                    let what = if t.ty == 16 { "a comment" } else { "a script item" };
                    return Err(refuse(format!("{} is {what} (type {})", tree.shown(i), t.ty)));
                }
                Kind::Trigger { .. } if n.parent.is_none() => return Err(refuse(format!("{} is a trigger outside every category", tree.shown(i)))),
                Kind::Var { .. } => return Err(refuse(format!("{} places a variable in the tree ($ in order.txt)", tree.shown(i)))),
                _ => {}
            }
        }
    }
    let root = match (&tree.root, classic) {
        (Some(r), false) => Some(r),
        (None, false) => return Err(bad(format!("map/{ROOT_FILE} has no map item (\"root\"), which a Reforged tree needs"))),
        _ => None,
    };
    let var_at: HashMap<&str, usize> = tree.vars.iter().enumerate().map(|(k, v)| (v.v.name.as_str(), k)).collect();
    // Ids.
    let mut used: Vec<HashSet<u32>> = vec![HashSet::new(); 8];
    if let Some(id) = root.and_then(|r| r.id) {
        used[0].insert(id);
    }
    for n in &tree.nodes {
        if let Some(id) = n.id {
            let ty = match &n.kind {
                Kind::Folder { ty, .. } => *ty,
                Kind::Trigger { t, .. } => t.ty,
                Kind::Var { .. } => 64,
            };
            used[type_index(ty)].insert(id);
        }
    }
    for v in &tree.vars {
        if let Some(id) = v.id {
            used[6].insert(id);
        }
    }
    let mut counts: Vec<Count> = match &tree.counts {
        Some(c) if c.len() == 8 => c.clone(),
        Some(c) => return Err(bad(format!("map/{ROOT_FILE}: \"counts\" has {} entries, not 8", c.len()))),
        None => (0..8u32)
            .map(|k| Count { count: used[k as usize].iter().filter(|id| *id >> 24 == k).map(|id| (id & 0xFF_FFFF) + 1).max().unwrap_or(0), deleted: Vec::new() })
            .collect(),
    };
    let mut fresh = |k: usize, used: &mut Vec<HashSet<u32>>| -> u32 {
        let mut n = counts[k].count;
        // A count from the root file can be at the top of its range: the numbers wrap as the field does.
        while used[k].contains(&(((k as u32) << 24) | (n & 0xFF_FFFF))) {
            n = n.wrapping_add(1);
        }
        let id = ((k as u32) << 24) | (n & 0xFF_FFFF);
        used[k].insert(id);
        counts[k].count = counts[k].count.max(n.wrapping_add(1));
        id
    };
    let mut var_ids: Vec<Option<u32>> = tree.vars.iter().map(|v| v.id).collect();
    let mut ids: Vec<u32> = Vec::with_capacity(tree.nodes.len());
    let root_id = root.map(|r| r.id.unwrap_or_else(|| fresh(0, &mut used)));
    let mut next_category = tree.nodes.iter().filter(|n| matches!(n.kind, Kind::Folder { .. })).filter_map(|n| n.id).max().map_or(0, |m| m.wrapping_add(1));
    for (i, n) in tree.nodes.iter().enumerate() {
        let id = match (&n.kind, n.id) {
            (Kind::Var { name }, _) => {
                let k = *var_at.get(name.as_str()).ok_or_else(|| bad(format!("{} names no variable of a variables.json", tree.shown(i))))?;
                match var_ids[k] {
                    Some(id) => id,
                    None if classic => 0,
                    None => {
                        let id = fresh(6, &mut used);
                        var_ids[k] = Some(id);
                        id
                    }
                }
            }
            (_, Some(id)) => id,
            (Kind::Folder { .. }, None) if classic => {
                let id = next_category;
                next_category = next_category.wrapping_add(1);
                id
            }
            (Kind::Folder { ty, .. }, None) => fresh(type_index(*ty), &mut used),
            (Kind::Trigger { .. }, None) if classic => 0,
            (Kind::Trigger { t, .. }, None) => fresh(type_index(t.ty), &mut used),
        };
        ids.push(id);
    }
    if !classic {
        for id in var_ids.iter_mut().filter(|id| id.is_none()) {
            *id = Some(fresh(6, &mut used));
        }
    }
    // Items and texts.
    let mut items = Vec::with_capacity(tree.nodes.len() + 1);
    if let (Some(r), Some(id)) = (root, root_id) {
        items.push(Item::Category(Category { ty: 1, id, name: r.name.clone(), is_comment: r.is_comment, expanded: r.expanded, parent: -1 }));
    }
    let top = root_id.map_or(-1, |id| id as i32);
    let mut texts = Vec::new();
    let mut node_parent: HashMap<&str, i32> = HashMap::new();
    let mut trigger_index = 0u32;
    for (i, n) in tree.nodes.iter().enumerate() {
        let parent = n.parent.map_or(top, |p| ids[p] as i32);
        match &n.kind {
            Kind::Folder { ty, name, is_comment, expanded } => items.push(Item::Category(Category {
                ty: *ty,
                id: ids[i],
                name: name.clone(),
                is_comment: *is_comment,
                expanded: if classic { 1 } else { *expanded },
                parent: if classic { -1 } else { parent },
            })),
            Kind::Trigger { t, text } => {
                let mut t = t.clone();
                t.id = if classic { trigger_index } else { ids[i] };
                t.parent = parent;
                trigger_index += 1;
                if has_slot(t.ty) {
                    if is_script(&t) && text.is_none() {
                        return Err(bad(format!("{} has no text", tree.shown(i))));
                    }
                    texts.push(text.clone());
                }
                items.push(Item::Trigger(t));
            }
            Kind::Var { name } => {
                node_parent.insert(name, parent);
                items.push(Item::Element(Element { ty: 64, id: ids[i], name: name.clone(), parent }));
            }
        }
    }
    // The variable table.
    let tree_order = tree.tree_order();
    let order = match &tree.variable_order {
        Some(o) => {
            let a: BTreeSet<&str> = o.iter().map(String::as_str).collect();
            let b: BTreeSet<&str> = tree_order.iter().map(String::as_str).collect();
            if a == b && a.len() == o.len() {
                o.clone()
            } else {
                warnings.push(format!("map/{ROOT_FILE}: \"variableOrder\" doesn't list the variables there are, so the tree's order is used"));
                tree_order
            }
        }
        None => tree_order,
    };
    let variables = order
        .iter()
        .enumerate()
        .map(|(i, name)| {
            let k = var_at[name.as_str()];
            let var = &tree.vars[k];
            let mut v = var.v.clone();
            if classic {
                v.id = i as u32;
                v.parent = -1;
            } else {
                v.id = var_ids[k].unwrap_or(0);
                v.parent = node_parent.get(name.as_str()).copied().unwrap_or(var.v.parent);
            }
            v
        })
        .collect();
    let tf = TriggerFile { reforged: tree.reforged, version: tree.version, counts: if classic { Vec::new() } else { counts }, unknown: tree.unknown, variables, items };
    let w = Wct { reforged: tree.wct_reforged, version: tree.wct_version, comment: tree.wct_comment.clone(), header: tree.header.clone(), texts };
    Ok((tf, w, warnings))
}

/// Errs on a name, description, value or comment holding a zero byte (`\u0000`, or U+10FF00, which `crate::lossless`
/// writes as one): war3map.wtg ends its strings with one, so such a string would break the file. Texts (war3map.wct)
/// may hold them: they are stored with their length.
pub(super) fn check_strings(tree: &Tree) -> Result<()> {
    use crate::wtg::Param;
    fn zero(s: &str) -> bool {
        s.contains('\0') || s.contains(ZERO)
    }
    fn param(p: &Param) -> bool {
        zero(&p.value) || p.call.as_ref().is_some_and(|c| zero(&c.name) || c.params.iter().any(param)) || p.index.as_deref().is_some_and(param)
    }
    fn eca(e: &Eca) -> bool {
        zero(&e.name) || e.params.iter().any(param) || e.children.iter().any(eca)
    }
    let refuse = |what: String| Err(bad(format!("{what} holds a zero byte, which war3map.wtg can't store in a name or value")));
    if zero(&tree.wct_comment) {
        return refuse(format!("map/{ROOT_FILE}: \"wctComment\""));
    }
    if tree.root.as_ref().is_some_and(|r| zero(&r.name)) {
        return refuse(format!("map/{ROOT_FILE}: the map item's name"));
    }
    for (i, n) in tree.nodes.iter().enumerate() {
        let bad = match &n.kind {
            Kind::Folder { name, .. } | Kind::Var { name } => zero(name),
            Kind::Trigger { t, .. } => zero(&t.name) || zero(&t.description) || t.ecas.iter().any(eca),
        };
        if bad {
            return refuse(tree.shown(i));
        }
    }
    for v in &tree.vars {
        if [&v.v.name, &v.v.ty, &v.v.initial_value].iter().any(|s| zero(s)) {
            return refuse(format!("the variable {:?} (a variables.json in map/{DIR}/)", v.v.name));
        }
    }
    Ok(())
}
