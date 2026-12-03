//! Unpack and pack: `split_map`, `assemble`, the script mode, a sync's trigger files.

use super::*;

// ---------------------------------------------------------------- unpack and pack

/// The files of `map/triggers/` for a map's war3map.wtg and war3map.wct (keys relative to `map/`), read with the
/// game's TriggerData. The files are read back as pack reads them and must give both files byte for byte; Err: why
/// not (unpack then keeps both raw).
pub fn split_map(wtg_bytes: &[u8], wct_bytes: &[u8], data: &TriggerData, lang: Lang) -> Result<BTreeMap<String, Vec<u8>>> {
    let tf = wtg::parse(wtg_bytes, data)?;
    let w = wct::parse(wct_bytes)?;
    let tree = from_binary(&tf, &w)?;
    let files = to_files(&tree, lang, None)?;
    same_bytes(&files, wtg_bytes, wct_bytes)?;
    Ok(files)
}

/// Errs unless `files` (the layout) pack into these war3map.wtg and war3map.wct.
pub(super) fn same_bytes(files: &BTreeMap<String, Vec<u8>>, wtg_bytes: &[u8], wct_bytes: &[u8]) -> Result<()> {
    let (back, _) = from_files(files)?;
    let (tf, w, _) = to_binary(&back)?;
    if wtg::write(&tf) != wtg_bytes {
        return Err(bad(format!("war3map.wtg doesn't come back byte for byte from map/{DIR}/")));
    }
    if wct::write(&w) != wct_bytes {
        return Err(bad(format!("war3map.wct doesn't come back byte for byte from map/{DIR}/")));
    }
    Ok(())
}

/// Whether project files (relative to `map/`) hold the layout: `triggers/triggers.json`, unless packed raw (a file of
/// the map's own by that name).
pub fn is_layout(files: &BTreeMap<String, Vec<u8>>, raw: &[String]) -> bool {
    files.contains_key(ROOT_FILE) && !raw.iter().any(|r| r == ROOT_FILE)
}

/// Whether a project path is the layout's (below `map/triggers/`).
pub fn is_layout_path(path: &str) -> bool {
    FOLDER.holds_exact(path)
}

/// Errs on a GUI function the game's TriggerData doesn't know, or one given another number of parameters than it
/// takes: war3map.wtg stores parameters without a count, so such a file can't be read back (by the World Editor
/// either). Names the file.
pub fn check_functions(tree: &Tree, data: &TriggerData) -> Result<()> {
    use crate::wtg::Param;
    fn param(p: &Param, data: &TriggerData) -> std::result::Result<(), String> {
        if let Some(c) = &p.call {
            if c.has_params {
                let n = data.arg_count(c.kind, &c.name).ok_or_else(|| format!("\"{}\" isn't a function of the game's TriggerData.txt", c.name))?;
                if n != c.params.len() {
                    return Err(format!("\"{}\" takes {n} parameters, the file gives {}", c.name, c.params.len()));
                }
            }
            for q in &c.params {
                param(q, data)?;
            }
        }
        match &p.index {
            Some(i) => param(i, data),
            None => Ok(()),
        }
    }
    fn eca(e: &Eca, data: &TriggerData) -> std::result::Result<(), String> {
        let n = data.arg_count(e.kind, &e.name).ok_or_else(|| format!("\"{}\" isn't a function of the game's TriggerData.txt", e.name))?;
        if n != e.params.len() {
            return Err(format!("\"{}\" takes {n} parameters, the file gives {}", e.name, e.params.len()));
        }
        for p in &e.params {
            param(p, data)?;
        }
        e.children.iter().try_for_each(|c| eca(c, data))
    }
    for (i, n) in tree.nodes.iter().enumerate() {
        if let Kind::Trigger { t, .. } = &n.kind {
            t.ecas.iter().try_for_each(|e| eca(e, data)).map_err(|m| bad(format!("{}: {m}", tree.shown(i))))?;
        }
    }
    Ok(())
}

/// war3map.wtg and war3map.wct of the layout in project files, for `lang`, and the warnings. Check Trigger Tree
/// (`crate::trigger_check`) runs first: its errors (conflict markers, files that can't be read, a variable defined
/// twice differently, names only case tells apart, a script file in the other language, …) stop the pack; the rest,
/// a stored id found twice too, is told; nothing is repaired here. With the game's TriggerData, a GUI function it doesn't
/// know is an error too (`check_functions`).
pub fn assemble(files: &BTreeMap<String, Vec<u8>>, lang: Lang, data: Option<&TriggerData>) -> Result<(Vec<u8>, Vec<u8>, Vec<String>)> {
    let issues = crate::trigger_check::check(files, Some(lang));
    let errors: Vec<String> = issues.iter().filter(|i| i.stops_pack()).map(ToString::to_string).collect();
    if !errors.is_empty() {
        let n = errors.len();
        let shown = errors.iter().take(10).cloned().collect::<Vec<_>>().join("; ");
        let more = if n > 10 { format!("; and {} more", n - 10) } else { String::new() };
        return Err(bad(format!(
            "map/{DIR}/ has {n} error{} (Check Trigger Tree), so it isn't packed: {shown}{more}. W3Proj Studio's Problems view or `w3proj triggers --check` lists them, with fixes where one is safe",
            if n == 1 { "" } else { "s" }
        )));
    }
    let mut warnings: Vec<String> = issues.iter().map(ToString::to_string).collect();
    let (tree, _) = from_files(files)?;
    check_language(&tree, lang)?;
    if let Some(data) = data {
        check_functions(&tree, data)?;
    }
    let (tf, w, more) = to_binary(&tree)?;
    warnings.extend(more);
    Ok((wtg::write(&tf), wct::write(&w), warnings))
}

/// The script mode `triggers.json` names, when the project files hold the layout.
pub fn script_mode(files: &BTreeMap<String, Vec<u8>>) -> Result<Option<ScriptMode>> {
    files.get(ROOT_FILE).map(|b| mode_of(b)).transpose()
}

pub(super) fn mode_of(bytes: &[u8]) -> Result<ScriptMode> {
    let shown = format!("map/{ROOT_FILE}");
    let v = parse_json(bytes, &shown)?;
    match v.get("script") {
        None | Some(Value::Null) => Ok(ScriptMode::Kept),
        Some(s) => s.as_str().and_then(ScriptMode::parse).ok_or_else(|| bad(format!("{shown}: \"script\" is \"generated\" or \"kept\", not {s}"))),
    }
}

/// The script mode of a project whose `map/` folder this is; None without the layout. A root file that is there but
/// can't be read is an error.
pub fn script_mode_on_disk(map_dir: &Path) -> Result<Option<ScriptMode>> {
    match std::fs::read(map_dir.join(DIR).join(ROOT_JSON)) {
        Ok(b) => mode_of(&b).map(Some),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(Error::Project(format!("map/{ROOT_FILE} can't be read: {e}"))),
    }
}

/// What `set_script_mode` did.
#[derive(Debug, PartialEq, Eq, serde::Serialize)]
pub struct ModeChange {
    /// The mode before.
    pub was: &'static str,
    /// The script moved (its name: `war3map.j` or `war3map.lua`), None when there was none to move.
    pub moved: Option<String>,
}

/// Switches a project's map script between a tracked file (`kept`: `map/war3map.j|lua`) and a generated one in the store
/// (`generated`: `build/derived/`, `crate::derived`). The script there is moved to the other place as it is (the caller
/// makes it again afterwards); the record of what a generated script was made from is cleared either way (a moved script
/// isn't known to follow anything). Order, so no step loses the script: the new place written, then `triggers.json`, then
/// the old place removed. Refused, nothing written: a project without `map/triggers/` (its triggers kept raw, or none:
/// its script stays tracked), a `triggers.json` that can't be read, both `war3map.j` and `war3map.lua` at the old place,
/// or a different script already at the new place (moving one would replace the other: delete one first). The same
/// mode again changes nothing.
pub fn set_script_mode(project: &Path, mode: ScriptMode) -> Result<ModeChange> {
    use crate::derived;
    let map_dir = project.join(crate::project::MAP_DIR);
    let path = map_dir.join(DIR).join(ROOT_JSON);
    let shown = format!("map/{ROOT_FILE}");
    let bytes = match std::fs::read(&path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Err(Error::Project(format!(
                "the project has no {shown} (its triggers are kept raw, or it has none), so its map script stays a tracked file in map/"
            )))
        }
        Err(e) => return Err(Error::Project(format!("{shown} can't be read: {e}"))),
    };
    let was = mode_of(&bytes)?;
    if was == mode {
        return Ok(ModeChange { was: was.as_str(), moved: None });
    }
    let mut doc = match parse_json(&bytes, &shown)? {
        Value::Object(m) => m,
        _ => return Err(bad(format!("{shown} isn't a JSON object"))),
    };
    doc.insert("script".into(), mode.as_str().into());
    let tracked: Vec<(String, Vec<u8>)> = match std::fs::read_dir(&map_dir) {
        Ok(entries) => {
            let mut out = Vec::new();
            for entry in entries {
                let entry = entry?;
                let name = entry.file_name().to_string_lossy().into_owned();
                if derived::SCRIPT_FILES.iter().any(|s| s.eq_ignore_ascii_case(&name)) && entry.file_type()?.is_file() {
                    let b = std::fs::read(entry.path()).map_err(|e| Error::Project(format!("map/{name} can't be read: {e}")))?;
                    out.push((name, b));
                }
            }
            out
        }
        Err(e) => return Err(Error::Project(format!("map/ can't be read: {e}"))),
    };
    let stored: Vec<(String, Vec<u8>)> = derived::read_script_store(project)?.into_iter().collect();
    let store_shown = derived::STORE_DIR.join("/");
    let (from, to, from_shown, to_shown) = match mode {
        ScriptMode::Generated => (&tracked, &stored, "map".to_string(), store_shown.clone()),
        ScriptMode::Kept => (&stored, &tracked, store_shown.clone(), "map".to_string()),
    };
    if from.len() > 1 {
        return Err(Error::Project(format!("{from_shown}/ has both {} and {}: keep one (delete the other), then try again", from[0].0, from[1].0)));
    }
    if let (Some((name, b)), Some((other, ob))) = (from.first(), to.first()) {
        if !(name.eq_ignore_ascii_case(other) && b == ob) {
            return Err(Error::Project(format!(
                "{from_shown}/{name} and {to_shown}/{other} are both there: moving one would replace the other; delete the one you don't want, then try again"
            )));
        }
    }
    let moved = from.first().map(|(n, _)| n.clone());
    match (mode, from.first()) {
        (ScriptMode::Generated, Some((name, b))) => derived::sync_script_store(project, Some((name, b)))?,
        (ScriptMode::Kept, Some((name, b))) => crate::project::write_atomic(&map_dir.join(name), b)?,
        _ => {}
    }
    if mode == ScriptMode::Generated {
        derived::ensure_ignored(project)?;
    }
    crate::project::write_atomic(&path, &root_json(&doc))?;
    match (mode, from.first()) {
        (ScriptMode::Generated, Some((name, _))) => std::fs::remove_file(map_dir.join(name))?,
        (ScriptMode::Kept, Some(_)) => derived::sync_script_store(project, None)?,
        _ => {}
    }
    derived::clear_script_record(project)?;
    Ok(ModeChange { was: was.as_str(), moved })
}

/// The layout's files on disk (keys relative to `map/`); none without `map/triggers/`. One that can't be read is an error.
pub fn read_disk(map_dir: &Path) -> Result<BTreeMap<String, Vec<u8>>> {
    FOLDER.read_disk(map_dir)
}

/// The map script of project files (relative to `map/`): its name and bytes.
pub(super) fn script_in(files: &BTreeMap<String, Vec<u8>>) -> Option<(String, Vec<u8>)> {
    crate::derived::SCRIPT_FILES.iter().find_map(|s| files.iter().find(|(k, _)| k.eq_ignore_ascii_case(s)).map(|(k, b)| (k.clone(), b.clone())))
}

/// For a sync from a map into a project (`files`: the map's, relative to `map/`, the layout made by `split_map`):
/// items that have a file in the project's `map/triggers/` keep its name (so a `~2` doesn't move to another item, and
/// a file renamed by hand stays so), and the script mode is decided. The map's script is "generated" when Studio wrote
/// it (the project's `build/generated-script` holds its hash) or it is the generated one the project has already;
/// then it is taken out of `files` and returned, for the store (`crate::derived`). Otherwise it is "kept", a tracked
/// file in `map/`. Nothing happens to files without the layout. The renamed files must pack into the same
/// war3map.wtg and war3map.wct, or the sync stops.
pub fn prepare_sync(project: &Path, files: &mut BTreeMap<String, Vec<u8>>) -> Result<Option<(String, Vec<u8>)>> {
    if !files.contains_key(ROOT_FILE) {
        return Ok(None);
    }
    let map_dir = project.join(crate::project::MAP_DIR);
    let disk = read_disk(&map_dir)?;
    let (mut tree, _) = from_files(files)?;
    let (tf, w, _) = to_binary(&tree)?;
    // Files on disk that can't be read keep no names (the map's files replace them anyway).
    let old = (!disk.is_empty()).then(|| from_files(&disk).ok().map(|(t, _)| t)).flatten();
    let script = script_in(files);
    let generated = match &script {
        Some((name, bytes)) => {
            // The stamp is the hash of the script's lossless text (the app's readScriptFile): one in an old code page too.
            let studios = crate::derived::script_stamp(project).is_some_and(|stamp| crate::derived::script_hash(&crate::lossless::decode(bytes)) == stamp);
            let already = old.as_ref().is_some_and(|t| t.script == ScriptMode::Generated)
                && crate::derived::read_script_store(project)?.iter().any(|(k, b)| k.eq_ignore_ascii_case(name) && b == bytes);
            studios || already
        }
        None => false,
    };
    tree.script = if generated { ScriptMode::Generated } else { ScriptMode::Kept };
    let renamed = to_files(&tree, tree.lang_hint(), old.as_ref())?;
    same_bytes(&renamed, &wtg::write(&tf), &wct::write(&w))?;
    files.retain(|k, _| !is_layout_path(k));
    files.extend(renamed);
    if generated {
        if let Some((name, _)) = &script {
            return Ok(files.remove(name).map(|b| (name.clone(), b)));
        }
    }
    Ok(None)
}

/// A made-up map's war3map.wtg and war3map.wct for tests (the functions are those of tests/fixtures/TriggerData.txt):
/// Reforged with the map item, a category, a library folder with a folder in it, GUI triggers with nested ECAs, a
/// custom-text trigger (CRLF), script items (LF, no final newline, a zero byte), a comment, variable nodes in two
/// folders with a table order that isn't the tree's, unsorted deleted ids and a header. `classic`: a Classic (version
/// 7) map with two categories, a GUI and a custom-text trigger, no comment, script item or node.
pub fn sample_map(classic: bool) -> (Vec<u8>, Vec<u8>) {
    use crate::wtg::{Call, Param};
    let param = |ty: i32, value: &str| Param { ty, value: value.into(), call: None, index: None };
    let eca = |kind: u32, group: Option<u32>, name: &str, params: Vec<Param>, children: Vec<Eca>| Eca { kind, group, name: name.into(), enabled: true, params, children };
    let call = Param { ty: 2, value: "GetFooValue".into(), call: Some(Box::new(Call { kind: 3, name: "GetFooValue".into(), has_params: true, params: vec![param(0, "2")], trailer: Some(0) })), index: None };
    let gui_ecas = vec![
        eca(0, None, "MapFooStart", Vec::new(), Vec::new()),
        eca(1, None, "IsFooReady", vec![param(0, "1"), call], Vec::new()),
        eca(2, None, "IfThenElseMultiple", Vec::new(), vec![eca(1, Some(0), "IsFooReady", vec![param(0, "1"), param(0, "3")], Vec::new()), eca(2, Some(1), "LogFoo", vec![param(3, "\"then\"")], Vec::new())]),
        eca(2, None, "DoFooThing", vec![param(3, "\"x\""), param(0, "1.5")], Vec::new()),
    ];
    let trigger = |ty: u32, name: &str, custom: bool, id: u32, parent: i32, ecas: Vec<Eca>| {
        Item::Trigger(Trigger { ty, name: name.into(), description: format!("About {name}.\nSecond line."), is_comment: u32::from(ty == 16), id, enabled: true, is_custom: custom, initially_off: false, run_on_init: false, parent, ecas })
    };
    let cat = |ty: u32, name: &str, id: u32, parent: i32| Item::Category(Category { ty, id, name: name.into(), is_comment: 0, expanded: 1, parent });
    let var = |name: &str, ty: &str, id: u32, parent: i32| Variable { name: name.into(), ty: ty.into(), unknown: 1, is_array: false, array_size: 1, initialized: true, initial_value: "3".into(), id, parent };
    let setup = "function Trig_Setup_Players_Actions takes nothing returns nothing\r\nendfunction\r\nfunction InitTrig_Setup_Players takes nothing returns nothing\r\nendfunction\r\n";
    if classic {
        let items = vec![cat(4, "Initialization", 0, -1), cat(4, "Setup", 3, -1), trigger(8, "Melee Initialization", false, 0, 0, gui_ecas.into_iter().map(|mut e| { e.children.clear(); e }).collect()), trigger(8, "Setup Players", true, 1, 3, Vec::new())];
        let tf = TriggerFile { reforged: false, version: 7, counts: Vec::new(), unknown: 2, variables: vec![var("Counter", "integer", 0, -1)], items };
        let w = Wct { reforged: false, version: 1, comment: String::new(), header: Some(Some("// header\n".into())), texts: vec![None, Some(setup.into())] };
        return (wtg::write(&tf), wct::write(&w));
    }
    let (initialization, systems, sub): (i32, i32, i32) = (2 << 24, 1 << 24, (2 << 24) | 1);
    let items = vec![
        cat(1, "Sample.w3x", 0, -1),
        cat(4, "Initialization", initialization as u32, 0),
        trigger(8, "Melee Initialization", false, 3 << 24, initialization, gui_ecas),
        trigger(8, "Setup Players", true, (3 << 24) | 1, initialization, Vec::new()),
        Item::Element(Element { ty: 64, id: 6 << 24, name: "BossHP".into(), parent: initialization }),
        cat(2, "Systems", systems as u32, 0),
        trigger(32, "Damage Engine", true, 5 << 24, systems, Vec::new()),
        trigger(16, "-----", false, 4 << 24, systems, Vec::new()),
        cat(4, "Sub", sub as u32, systems),
        trigger(8, "Nested", false, (3 << 24) | 2, sub, Vec::new()),
        trigger(32, "Padded", true, (5 << 24) | 1, sub, Vec::new()),
        Item::Element(Element { ty: 64, id: (6 << 24) | 1, name: "Counter".into(), parent: 0 }),
    ];
    let mut counts: Vec<Count> = [1, 1, 3, 4, 1, 2, 2, 0].iter().map(|&count| Count { count, deleted: Vec::new() }).collect();
    counts[2].deleted = vec![2];
    counts[3].deleted = vec![3, 0x10];
    counts[3].count = 0x11;
    let variables = vec![var("Counter", "integer", (6 << 24) | 1, 0), var("BossHP", "real", 6 << 24, initialization)];
    let tf = TriggerFile { reforged: true, version: 7, counts, unknown: 2, variables, items };
    let texts = vec![None, Some(setup.into()), Some("library DamageEngine\n    // ...\nendlibrary".into()), None, Some("library Padded\nendlibrary\0\0".into())];
    let w = Wct { reforged: true, version: 1, comment: String::new(), header: Some(Some("// header\r\n".into())), texts };
    (wtg::write(&tf), wct::write(&w))
}
