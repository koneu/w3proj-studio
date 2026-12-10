//! A project into an archive: encoding, the pack's warnings, the import list, `pack`.

use super::*;

#[derive(Debug, Serialize)]
pub struct PackReport {
    pub output: PathBuf,
    pub files: usize,
    pub bytes: usize,
    /// What `pack_pruned` did to war3map.wts; `None` for `pack`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub strings: Option<wts::PruneOutcome>,
    /// What the packed map has that the user should know (chapter maps' as `maps/<folder>/…`): a
    /// script whose ally priorities aren't those the pack worked out (`allies::script_agrees`), no script or no
    /// war3map.wtg (`missing_map_files`).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
    /// The languages' string tables the packed import list names and the project's didn't (`list_locale_tables`), as
    /// `<import list>: <archive name>` (chapter maps' as `maps/<folder>/…`).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub listed_locale_tables: Vec<String>,
}

/// Project files (relative to `map/`) → archive files.
pub fn encode_files(
    files: &BTreeMap<String, Vec<u8>>,
    raw: &[String],
    codecs: &Registry,
) -> Result<BTreeMap<String, Vec<u8>>> {
    encode_files_noting(files, raw, codecs, &mut Vec::new())
}

/// `encode_files`, with what is worth a warning into `warnings` (the trigger folders' order.txt entries that aren't
/// there, a variable defined twice alike, …). The trigger folders (`map/triggers/`) pack into war3map.wtg and
/// war3map.wct (`crate::trigger_layout::assemble`, in the map's script language).
pub fn encode_files_noting(
    files: &BTreeMap<String, Vec<u8>>,
    raw: &[String],
    codecs: &Registry,
    warnings: &mut Vec<String>,
) -> Result<BTreeMap<String, Vec<u8>>> {
    let mut enc = Encoding::start(files, raw, codecs, warnings)?;
    for (path, bytes) in files {
        enc.add(path, std::borrow::Cow::Borrowed(&bytes[..]))?;
    }
    Ok(enc.out)
}

/// `encode_files_noting` of files the caller is done with: each project file's bytes are freed as it is encoded, and
/// a file without a codec goes into the archive as it is, not copied.
pub fn encode_files_owned(
    files: BTreeMap<String, Vec<u8>>,
    raw: &[String],
    codecs: &Registry,
    warnings: &mut Vec<String>,
) -> Result<BTreeMap<String, Vec<u8>>> {
    let mut enc = Encoding::start(&files, raw, codecs, warnings)?;
    for (path, bytes) in files {
        enc.add(&path, std::borrow::Cow::Owned(bytes))?;
    }
    Ok(enc.out)
}

/// Project files into archive files, one by one (`encode_files_noting`).
struct Encoding<'a> {
    raw: &'a [String],
    codecs: &'a Registry,
    /// The files hold the trigger layout, the object layout: their files are packed already.
    triggers: bool,
    objects: bool,
    out: BTreeMap<String, Vec<u8>>,
    /// Archive name in upper case → the project path (or layout folder) it comes from.
    seen: BTreeMap<String, String>,
}

impl<'a> Encoding<'a> {
    /// The layouts' archive files, made from all of `files`.
    fn start(files: &BTreeMap<String, Vec<u8>>, raw: &'a [String], codecs: &'a Registry, warnings: &mut Vec<String>) -> Result<Self> {
        use crate::trigger_layout as tl;
        let mut out: BTreeMap<String, Vec<u8>> = BTreeMap::new();
        let mut seen: BTreeMap<String, String> = BTreeMap::new();
        // The object folders (`map/objects/`) pack into the packed object files of the map or campaign
        // (`crate::object_layout::assemble`).
        let objects = crate::object_layout::is_layout(files, raw);
        crate::object_layout::check_root(files, raw)?;
        if objects {
            let prefix = crate::object_layout::Prefix::of_files(files);
            for (name, data) in crate::object_layout::assemble(files, raw, prefix, warnings)? {
                seen.insert(name.to_ascii_uppercase(), format!("{}/", crate::object_layout::DIR));
                out.insert(name, data);
            }
        }
        let triggers = tl::is_layout(files, raw);
        if triggers {
            let (wtg, wct, notes) = tl::assemble(files, tl::language(files, codecs), codecs.trigger_data().as_deref()).map_err(|e| Error::Project(e.to_string()))?;
            warnings.extend(notes);
            for (name, data) in [(tl::WTG, wtg), (tl::WCT, wct)] {
                seen.insert(name.to_ascii_uppercase(), format!("{}/", tl::DIR));
                out.insert(name.to_string(), data);
            }
        }
        Ok(Encoding { raw, codecs, triggers, objects, out, seen })
    }

    /// One project file (in `files`' order, after `start`).
    fn add(&mut self, path: &str, bytes: std::borrow::Cow<'_, [u8]>) -> Result<()> {
        use crate::trigger_layout as tl;
        let raw = self.raw;
        if self.triggers && tl::is_layout_path(path) && !raw.iter().any(|r| r == path) {
            return Ok(());
        }
        if self.objects && crate::object_layout::is_layout_file(path, raw) {
            return Ok(());
        }
        let (name, data) = match self.codecs.for_project_path(path) {
            Some((stem, codec)) if !raw.iter().any(|r| r == path) => {
                let name = paths::to_archive_name(&stem);
                let data = codec
                    .encode(&name, &bytes)
                    .map_err(|e| Error::Project(format!("{path}: {e}")))?;
                (name, data)
            }
            _ => (paths::to_archive_name(path), bytes.into_owned()),
        };
        if let Some(prev) = self.seen.insert(name.to_ascii_uppercase(), path.to_string()) {
            return Err(Error::Project(format!(
                "{prev} and {path} both map to archive file {name}"
            )));
        }
        self.out.insert(name, data);
        Ok(())
    }
}

/// The archive gets a (listfile) of its files and nothing else of the MPQ's bookkeeping, so a packed
/// map has one entry fewer than a World Editor save: (attributes), which holds a CRC32 (and maybe a
/// time and MD5) per block, is left out on purpose. Its values describe the original's blocks, so
/// carried over it would be wrong for the new ones, and the game loads maps without it (every map of
/// smoketest_maps that had one: only it went missing, 2026-11-16). (signature) is left out too: a
/// signature over other bytes is worse than none. `tests/pack_meta_files.rs` pins both. `w3proj pack
/// --attributes` writes a new one instead (`build_archive_with`).
pub fn build_archive(manifest: &Manifest, prefix: &[u8], files: BTreeMap<String, Vec<u8>>) -> Result<Vec<u8>> {
    build_archive_with(manifest, prefix, files, false)
}

/// `build_archive`; `attributes`: with a fresh (attributes) of the new blocks' CRC32s, as the World Editor's save
/// has it (`mpq::WriteOptions::attributes`), so the map has the same entries as one it saved.
pub fn build_archive_with(manifest: &Manifest, prefix: &[u8], files: BTreeMap<String, Vec<u8>>, attributes: bool) -> Result<Vec<u8>> {
    let mut builder = ArchiveBuilder::new(WriteOptions {
        sector_size_shift: manifest.archive.sector_size_shift,
        min_hash_table_size: manifest.archive.hash_table_size.unwrap_or(WriteOptions::default().min_hash_table_size),
        attributes,
        ..WriteOptions::default()
    });
    for (name, data) in files {
        builder.add(&name, data);
    }
    Ok(builder.write(prefix)?)
}

/// (manifest, map header bytes, files under `map/`)
pub type ProjectContents = (Manifest, Vec<u8>, BTreeMap<String, Vec<u8>>);

pub fn read_project(project: &Path) -> Result<ProjectContents> {
    let manifest = Manifest::load_map(project, "pack")?;
    let header_path = project.join(HEADER_FILE);
    let prefix = if there(&header_path)? {
        fs::read(header_path)?
    } else {
        manifest.map.as_ref().map(|m| m.to_bytes()).transpose()?.unwrap_or_default()
    };
    let map_dir = project.join(MAP_DIR);
    let mut files = BTreeMap::new();
    for rel in walk(&map_dir)? {
        files.insert(rel.clone(), fs::read(map_dir.join(&rel))?);
    }
    // Either terrain layout: a split one (map/terrain/) is assembled into war3map.w3e.txt here, and its derived files
    // come from the store (`crate::derived`). Whether they may go into a map is the caller's to decide (`w3proj pack`
    // checks the record); one also left in map/ is an error, as two of anything else.
    if crate::terrain_layout::flatten(&mut files)? {
        for (name, bytes) in crate::derived::read_store(project)? {
            if let Some(k) = files.keys().find(|k| k.eq_ignore_ascii_case(&name)) {
                return Err(Error::Project(format!(
                    "{MAP_DIR}/{k} and {}/{name} are both there: a split project keeps its derived files in the store; delete the one in {MAP_DIR}/",
                    crate::derived::STORE_DIR.join("/")
                )));
            }
            files.insert(name, bytes);
        }
    }
    // A generated map script (map/triggers/triggers.json "script": "generated") isn't in git: it comes from the store.
    // Whether it may go into a map is the caller's to decide (`w3proj pack` checks the record); one also in map/ is an
    // error. None there: the map has no script (`missing_map_files`).
    if crate::trigger_layout::script_mode(&files)? == Some(crate::trigger_layout::ScriptMode::Generated) {
        for (name, bytes) in crate::derived::read_script_store(project)? {
            if let Some(k) = files.keys().find(|k| crate::derived::SCRIPT_FILES.iter().any(|s| k.eq_ignore_ascii_case(s))) {
                return Err(Error::Project(format!(
                    "{MAP_DIR}/{k} and {}/{name} are both there: the project's map script is generated ({MAP_DIR}/{} \"script\": \"generated\"), \
                     so it lives in the store; delete {MAP_DIR}/{k}, or make the script a tracked file (\"script\": \"kept\") and delete the store's",
                    crate::derived::STORE_DIR.join("/"),
                    crate::trigger_layout::ROOT_FILE
                )));
            }
            files.insert(name, bytes);
        }
    }
    Ok((manifest, prefix, files))
}

/// A campaign has campaign info (war3campaign.w3f, raw or as JSON).
/// A path that can't be checked is an error, not "no campaign" (the output's extension follows it).
pub fn is_campaign_project(project: &Path) -> Result<bool> {
    let map = project.join(MAP_DIR);
    Ok(there(&map.join("war3campaign.w3f"))? || there(&map.join("war3campaign.w3f.json"))?)
}

/// Where `pack` writes without an output given: w3proj.toml's `[pack] output`, else [`build_output`]. An output that
/// isn't a path inside the project (absolute, a drive, or climbing out with `..`) is refused: a project cloned from
/// elsewhere would otherwise have `w3proj pack` write over any file. One outside comes from `pack -o` (or Pack As).
pub fn default_output(project: &Path, manifest: &Manifest) -> Result<PathBuf> {
    match &manifest.pack.output {
        Some(o) if o.is_empty() || Path::new(o).components().any(|c| !matches!(c, std::path::Component::Normal(_) | std::path::Component::CurDir)) => {
            Err(Error::Project(format!("w3proj.toml's [pack] output \"{o}\" isn't a path inside the project: give one like \"build/map.w3x\", or pack to a place outside with -o")))
        }
        Some(o) => Ok(project.join(o)),
        None => build_output(project),
    }
}

/// `build/<project folder's name>.w3x` (`.w3n` for a campaign): where `pack` writes when w3proj.toml names no output.
pub fn build_output(project: &Path) -> Result<PathBuf> {
    let name = project
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "map".into());
    let ext = if is_campaign_project(project)? { "w3n" } else { "w3x" };
    Ok(project.join("build").join(format!("{name}.{ext}")))
}

/// The app's record of dropped strings: `None` when it isn't there, `Err` (why) when it is there
/// and can't be read.
pub(super) fn read_pruned_record(project: &Path) -> std::result::Result<Option<String>, String> {
    let path = project.join(wts::PRUNED_STRINGS_FILE);
    match fs::read(&path) {
        Ok(bytes) => String::from_utf8(bytes).map(Some).map_err(|_| format!("{} isn't UTF-8 text", wts::PRUNED_STRINGS_FILE)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("{} is there but can't be read ({e})", wts::PRUNED_STRINGS_FILE)),
    }
}

/// What a map's archive (`encoded`: archive name → bytes) lacks that the game or the World Editor needs, as warnings;
/// the pack goes on and adds nothing. No map script (war3map.j, or war3map.lua for a Lua map): the game has nothing to
/// run. No war3map.wtg (protected, JASS-only maps leave it out): the World Editor refuses to open the map ("Trigger
/// data missing or invalid"); an empty one isn't made up, it would drop the triggers the script has. A campaign's own
/// archive (war3campaign.w3f) has neither.
pub(super) fn missing_map_files(encoded: &BTreeMap<String, Vec<u8>>) -> Vec<String> {
    let has = |name: &str| encoded.keys().any(|k| k.eq_ignore_ascii_case(name));
    if has("war3campaign.w3f") {
        return Vec::new();
    }
    let mut out = Vec::new();
    if !has("war3map.j") && !has("war3map.lua") {
        out.push(format!(
            "{MAP_DIR}/war3map.j is missing, so the packed map has no script and the game can't run it: Generate Map Script in \
             W3Proj Studio or `w3proj rebuild --only script` makes it"
        ));
    }
    if !has("war3map.wtg") {
        out.push(format!(
            "{MAP_DIR}/war3map.wtg is missing (protected maps leave it out), so the World Editor can't open the packed map \
             (\"Trigger data missing or invalid\"); the game runs it from its script, and no empty war3map.wtg is made up"
        ));
    }
    out
}

/// The entries of an import list (`war3map.imp`: u32 version, u32 count, {u8 flags, cstring path}[count]) as flags and
/// path; stops at the first entry that runs past the end or isn't UTF-8 (what follows can't be told).
pub(super) fn import_entries(bytes: &[u8]) -> Vec<(u8, String)> {
    let entries = crate::names::imp_walk(bytes).map(|l| l.entries).unwrap_or_default();
    entries.into_iter().map_while(|(flags, path)| std::str::from_utf8(path).ok().map(|p| (flags, p.to_string()))).collect()
}

/// The kinds of swap the World Editor's save was seen to drop: a sound listed under another sound extension, the
/// preview image (`war3mapPreview.*`), and a model listed as `.mdl` and held as `.mdx` (Blizzard's maps do that:
/// ForgottenHollow, SilverpineSprint; its save drops those files, a doodad using the model or not, and keeps the
/// entry: hidden World Editor, 2026-11-27). Not others: a `.tga` held as `.dds` isn't measured, and the map's own files
/// (war3mapMap.blp listed as war3mapmap.tga) are written by its save whatever the list says.
pub(super) fn measured_swap(entry: &str, held: &str) -> bool {
    let ext = |p: &str| p.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    let sound = |p: &str| matches!(ext(p).as_str(), "flac" | "ogg" | "mp3" | "wav");
    let preview = |p: &str| !p.contains('\\') && p.to_ascii_lowercase().starts_with("war3mappreview.");
    let model = ext(entry) == "mdl" && ext(held) == "mdx";
    (sound(entry) && sound(held)) || (preview(entry) && preview(held)) || model
}

/// Import list entries whose file the archive (`encoded`: archive name → bytes) holds only under another extension
/// (of the kinds `measured_swap` names), as warnings: (12)WormWar lists `war3mapPreview.tga` and nine sounds as `.flac` and holds a `.dds` and `.ogg` files.
/// The World Editor's save drops such a file without a word (we-compare corpus-saves-wormwar, branch we-corpus-saves,
/// 2026-11-20); this pack keeps it (the game reads a sound under its other extensions). An entry with the standard
/// path flags (5, 8) names its file in the import folder or as listed; a `/` in a path is a `\`.
pub(super) fn imports_under_other_extension(encoded: &BTreeMap<String, Vec<u8>>) -> Vec<String> {
    let lower: BTreeMap<String, &String> = encoded.keys().map(|k| (k.to_ascii_lowercase(), k)).collect();
    let stem = |p: &str| match p.rfind('.') {
        Some(i) if !p[i..].contains('\\') => p[..i].to_string(),
        _ => p.to_string(),
    };
    let mut by_stem: BTreeMap<String, Vec<&String>> = BTreeMap::new();
    for (l, k) in &lower {
        if l.rfind('.').is_some_and(|i| !l[i..].contains('\\')) {
            by_stem.entry(stem(l)).or_default().push(k);
        }
    }
    let mut out = Vec::new();
    for (list, folder) in [("war3map.imp", "war3mapImported"), ("war3campaign.imp", "war3campImported")] {
        let Some(bytes) = lower.get(list).map(|k| &encoded[*k]) else { continue };
        let entries: Vec<(u8, String)> = import_entries(bytes).into_iter().filter(|(_, p)| !p.is_empty()).map(|(f, p)| (f, p.replace('/', "\\"))).collect();
        // The archive names an entry can mean, lowercase.
        let forms_of = |flags: u8, path: &str| -> Vec<String> {
            let forms = if matches!(flags, 5 | 8) { vec![format!("{folder}\\{path}"), path.to_string()] } else { vec![path.to_string()] };
            forms.iter().map(|f| f.to_ascii_lowercase()).collect()
        };
        // A file an entry names as it is stays in the editor's save, whatever else lists it under another extension.
        let named: std::collections::BTreeSet<String> = entries.iter().flat_map(|(f, p)| forms_of(*f, p)).collect();
        for (flags, path) in &entries {
            let forms = forms_of(*flags, path);
            if forms.iter().any(|f| lower.contains_key(f)) {
                continue;
            }
            // Every file of the name: a model and its texture often share one.
            let held = forms.iter().filter(|f| *f != &stem(f)).filter_map(|f| by_stem.get(&stem(f))).flatten()
                .find(|held| measured_swap(path, held) && !named.contains(&held.to_ascii_lowercase()));
            if let Some(held) = held {
                out.push(format!(
                    "{MAP_DIR}/{list} lists {path}, but the map holds it as {held}: this pack keeps the file, the World \
                     Editor's save drops it without a warning"
                ));
            }
        }
    }
    out
}

/// How `pack_bytes_with` builds an archive and its chapter maps (`PackOptions` without the pruning, which is the
/// map's own only).
#[derive(Debug, Clone, Copy, Default)]
pub(super) struct BuildOptions<'a> {
    attributes: bool,
    list_locale_tables: bool,
    /// The map's own script replaced (`pack_with_script`); never a chapter map's.
    script: Option<&'a ScriptReplace>,
}

/// The map's script replaced in one pack, never in the project (`pack_with_script`): the app's Test Map adds its unit
/// recorder to the test copy this way (app/src/lib/script/recorder.ts). `name` is the script's archive name
/// (war3map.j or war3map.lua), `token` what `script_token` gave for the script `text` was made from: the pack refuses
/// when the script it packs is another (it changed since it was read), so a test copy never carries an older script.
#[derive(Debug, Clone)]
pub struct ScriptReplace {
    pub name: String,
    pub token: String,
    pub text: Vec<u8>,
}

/// What `ScriptReplace::token` holds for a script's bytes: their length and FNV-1a 64 hash, in hex.
pub fn script_token(bytes: &[u8]) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{:x}-{h:016x}", bytes.len())
}

/// The map's own script as a pack puts it in (war3map.j or war3map.lua, not a chapter map's), with its archive name;
/// `None` when the project has none. Two of them is an error: which one the test copy's recorder goes into would be a
/// guess.
pub fn packed_script(project: &Path) -> Result<Option<(String, Vec<u8>)>> {
    let (_, _, files) = read_project(project)?;
    let mut found = files.into_iter().filter(|(k, _)| k.eq_ignore_ascii_case("war3map.j") || k.eq_ignore_ascii_case("war3map.lua"));
    let first = found.next();
    if let (Some((a, _)), Some((b, _))) = (&first, found.next()) {
        return Err(Error::Project(format!("{MAP_DIR}/ has both {a} and {b}")));
    }
    Ok(first)
}

/// Puts `script`'s text in place of the archive file it names, refusing when that file isn't there or isn't the
/// script the text was made from.
fn replace_script(encoded: &mut BTreeMap<String, Vec<u8>>, script: &ScriptReplace) -> Result<()> {
    let key = encoded.keys().find(|k| k.eq_ignore_ascii_case(&script.name)).cloned();
    let Some(key) = key else {
        return Err(Error::Project(format!("the map has no {} to replace", script.name)));
    };
    if script_token(&encoded[&key]) != script.token {
        return Err(Error::Project(format!("{key} changed since it was read: nothing was packed, try again")));
    }
    encoded.insert(key, script.text.clone());
    Ok(())
}

/// The flags of an entry the World Editor's import makes (Studio's Import Manager too: lib/imports.ts NEW_IMPORT_FLAGS).
pub(super) const NEW_IMPORT_FLAGS: u8 = 21;

/// Whether an archive name is a language's copy of the string table `table` (`_Locales\deDE.w3mod\war3map.wts`, any
/// case; a `/` is a `\`).
pub(super) fn is_locale_table(name: &str, table: &str) -> bool {
    let lower = name.replace('/', "\\").to_ascii_lowercase();
    let Some(rest) = lower.strip_prefix("_locales\\") else { return false };
    rest.split_once('\\').is_some_and(|(folder, file)| folder.len() > ".w3mod".len() && folder.ends_with(".w3mod") && file == table)
}

/// The number of entries of an import list (`war3map.imp`: u32 version, u32 count, {u8 flags, cstring path}[count]) and
/// their paths in lower case, `/` as `\`; None unless the entries end exactly where the bytes do (anything else isn't
/// read whole, and a list that isn't must not be written to).
pub(super) fn import_list_whole(bytes: &[u8]) -> Option<(u32, Vec<String>)> {
    let list = crate::names::imp_walk(bytes).filter(|l| l.whole)?;
    Some((list.count, list.entries.iter().map(|(_, p)| String::from_utf8_lossy(p).replace('/', "\\").to_ascii_lowercase()).collect()))
}

/// `pack --list-locale-tables` (w3proj.toml `[pack] list_locale_tables = true`): the import list of the archive
/// (`encoded`: archive name → bytes; war3map.imp, a campaign's war3campaign.imp) gets an entry (flags 21, the editor's
/// own import) for each language's copy of its string table (`_Locales\x.w3mod\war3map.wts`, a campaign's
/// war3campaign.wts) it doesn't name, made when there is none: the World Editor's save keeps a file the list names and
/// drops one it doesn't (docs/testing/saved-data-rules.md "Languages' string tables"). The entries there stay byte for
/// byte. The tables listed, as `<list>: <name>`; an import list that can't be read whole is left as it is (Err: the
/// warning).
pub(super) fn list_locale_tables(encoded: &mut BTreeMap<String, Vec<u8>>) -> std::result::Result<Vec<String>, String> {
    let campaign = encoded.keys().any(|k| k.eq_ignore_ascii_case("war3campaign.w3f"));
    let (list, table) = if campaign { ("war3campaign.imp", "war3campaign.wts") } else { ("war3map.imp", "war3map.wts") };
    let tables: Vec<String> = encoded.keys().filter(|k| is_locale_table(k, table)).cloned().collect();
    if tables.is_empty() {
        return Ok(Vec::new());
    }
    let key = encoded.keys().find(|k| k.eq_ignore_ascii_case(list)).cloned();
    let (count, named) = match &key {
        Some(k) => import_list_whole(&encoded[k]).ok_or_else(|| {
            format!(
                "{MAP_DIR}/{list} can't be read whole, so the languages' string tables ({}) weren't added to it: the World \
                 Editor's save drops a table its import list doesn't name",
                tables.join(", ")
            )
        })?,
        None => (0, Vec::new()),
    };
    let fresh: Vec<String> = tables.into_iter().filter(|t| !named.contains(&t.replace('/', "\\").to_ascii_lowercase())).collect();
    if fresh.is_empty() {
        return Ok(Vec::new());
    }
    let total = u32::try_from(fresh.len()).ok().and_then(|n| count.checked_add(n)).ok_or_else(|| format!("{MAP_DIR}/{list} has too many entries to add to"))?;
    // A new list is version 1, as the World Editor writes it.
    let mut bytes = key.as_ref().map(|k| encoded[k].clone()).unwrap_or_else(|| [1u32.to_le_bytes(), 0u32.to_le_bytes()].concat());
    bytes[4..8].copy_from_slice(&total.to_le_bytes());
    for name in &fresh {
        bytes.push(NEW_IMPORT_FLAGS);
        bytes.extend_from_slice(&mpq::name::name_bytes(name));
        bytes.push(0);
    }
    encoded.insert(key.unwrap_or_else(|| list.to_string()), bytes);
    Ok(fresh.iter().map(|t| format!("{list}: {t}")).collect())
}

/// `prune`: the map's war3map.wts goes into the archive without the strings nothing refers to
/// (`wts::prune_files`; the project's files stay as they are), and what that did is put there. A
/// campaign's war3campaign.wts keeps what its own files and every chapter map's files refer to
/// (`wts::prune_campaign_files`), and each chapter map's war3map.wts is pruned as a map's, with
/// the chapter's own record (`outcome.chapters`). Builds a project's archive (chapter maps under
/// `maps/` are packed into it first); what the user should know about it goes into `warnings`.
/// `how`: the archive and its chapter maps get an (attributes) (`build_archive_with`), and their import lists the
/// languages' string tables they don't name (`list_locale_tables`; also where a project's own w3proj.toml asks for it),
/// those named into `listed`.
pub(super) fn pack_bytes_with(
    project: &Path,
    codecs: &Registry,
    prune: Option<&mut wts::PruneOutcome>,
    warnings: &mut Vec<String>,
    listed: &mut Vec<String>,
    how: BuildOptions<'_>,
) -> Result<(Vec<u8>, usize)> {
    pack_bytes_refs(project, codecs, prune, warnings, listed, how).map(|(bytes, count, _)| (bytes, count))
}

/// A split project whose store lacks pathing, shadows, the minimap or its icons (`derived::missing`; not those the map
/// it was unpacked from came without) is never packed, by any caller (`w3proj pack`, the app's Pack Map, MCP): the game
/// crashes when such a map is selected in Custom Game (play checklist 02, 2026-12-05) and doesn't make them itself.
fn refuse_missing_derived(project: &Path) -> Result<()> {
    let missing = crate::derived::missing(project)?;
    if missing.is_empty() {
        return Ok(());
    }
    // Something that isn't a file in a derived file's place (a folder) isn't missing: it can't be read.
    let store = crate::derived::STORE_DIR.iter().fold(project.to_path_buf(), |p, part| p.join(part));
    let unreadable: Vec<&str> = missing.iter().copied().filter(|name| store.join(name).exists()).collect();
    if !unreadable.is_empty() {
        return Err(Error::Project(format!(
            "{} can't be read in {}/ (not a file): a map without {} crashes the game, so it isn't packed",
            unreadable.join(", "),
            crate::derived::STORE_DIR.join("/"),
            if unreadable.len() == 1 { "it" } else { "them" }
        )));
    }
    Err(Error::Project(format!(
        "{} {} missing in {}/: a map without them crashes the game, so it isn't packed. Open the project in W3Proj Studio \
         and save the terrain, or run `w3proj rebuild`, then pack again",
        missing.join(", "),
        if missing.len() == 1 { "is" } else { "are" },
        crate::derived::STORE_DIR.join("/")
    )))
}

/// The string numbers a map's files refer to, as `wts::map_string_refs` gives them.
pub(super) type StringRefs = std::result::Result<BTreeSet<wts::StringNum>, String>;

/// `pack_bytes_with`, and (when pruning) every string number the project's files refer to, for its campaign's
/// war3campaign.wts.
pub(super) fn pack_bytes_refs(
    project: &Path,
    codecs: &Registry,
    mut prune: Option<&mut wts::PruneOutcome>,
    warnings: &mut Vec<String>,
    listed: &mut Vec<String>,
    how: BuildOptions<'_>,
) -> Result<(Vec<u8>, usize, Option<StringRefs>)> {
    refuse_missing_derived(project)?;
    let (manifest, prefix, mut files) = read_project(project)?;
    let attributes = how.attributes;
    // A campaign's setting reaches its chapter maps; a chapter's own reaches only it.
    let how = BuildOptions { list_locale_tables: how.list_locale_tables || manifest.pack.list_locale_tables, ..how };
    // Chapter maps first: a campaign's string table keeps what they refer to. What they say goes after the campaign's
    // own, as before.
    let maps_dir = project.join(MAPS_DIR);
    let mut chapters = Vec::new();
    let (mut chapter_warnings, mut chapter_listed) = (Vec::new(), Vec::new());
    let mut chapter_refs: StringRefs = Ok(BTreeSet::new());
    for dir in nested_projects(&maps_dir)? {
        let (mut inner, mut inner_listed) = (Vec::new(), Vec::new());
        let mut outcome = wts::PruneOutcome::default();
        let pruning = prune.is_some();
        let chapter = BuildOptions { script: None, ..how };
        let (bytes, _, refs) = pack_bytes_refs(&paths::join_rel(&maps_dir, &dir), codecs, pruning.then_some(&mut outcome), &mut inner, &mut inner_listed, chapter)?;
        chapter_warnings.extend(inner.into_iter().map(|w| format!("{MAPS_DIR}/{dir}/{w}")));
        chapter_listed.extend(inner_listed.into_iter().map(|w| format!("{MAPS_DIR}/{dir}/{w}")));
        if let (Ok(all), Some(refs)) = (&mut chapter_refs, refs) {
            match refs {
                Ok(r) => all.extend(r),
                Err(e) => chapter_refs = Err(format!("{MAPS_DIR}/{dir}: {e}")),
            }
        }
        if let Some(out) = prune.as_deref_mut() {
            if !outcome.is_empty() {
                out.chapters.insert(dir.clone(), outcome);
            }
        }
        chapters.push((dir, bytes));
    }
    let own_refs = prune.is_some().then(|| wts::map_string_refs(&files, codecs));
    if let Some(outcome) = prune {
        let chapters_of = std::mem::take(&mut outcome.chapters);
        let record = read_pruned_record(project);
        *outcome = if is_campaign_files(&files) {
            wts::prune_campaign_files(&mut files, record, chapter_refs, codecs)
        } else {
            wts::prune_files(&mut files, record, codecs)
        };
        outcome.chapters = chapters_of;
    }
    let mut encoded = encode_files_owned(files, &manifest.pack.raw, codecs, warnings)?;
    warnings.extend(missing_map_files(&encoded));
    warnings.extend(imports_under_other_extension(&encoded));
    if how.list_locale_tables {
        match list_locale_tables(&mut encoded) {
            Ok(names) => listed.extend(names),
            Err(why) => warnings.push(why),
        }
    }
    // A placement file of version 13 under a pre-Reforged editorVersion: the World Editor would crash
    // on it (`skin_editor_version_w3i`). Before the ally priorities, which work from this w3i.
    if let Some((key, raised)) = skin_editor_version_w3i(&encoded, codecs) {
        encoded.insert(key, raised);
    }
    // The ally priorities the World Editor's save works out (`allies`); a map whose masks already
    // match goes in byte for byte. The script stays as it is: when its priorities aren't those, it
    // was made from other start locations or players; only the app's generator makes it again (its
    // save, and `w3proj pack` before it packs, for a script Studio wrote).
    let worked = encoded
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("war3map.w3i"))
        .and_then(|(k, w3i)| Some((k.clone(), allies::pack_w3i(w3i, codecs)?)));
    if let Some((key, worked)) = worked {
        for (name, script) in encoded.iter().filter(|(k, _)| k.eq_ignore_ascii_case("war3map.j") || k.eq_ignore_ascii_case("war3map.lua")) {
            let what = match allies::script_agrees(&worked, script, codecs) {
                allies::ScriptPriorities::Agree => continue,
                allies::ScriptPriorities::Disagree => "doesn't set",
                allies::ScriptPriorities::Unknown => "can't be told to set",
            };
            warnings.push(format!(
                "{MAP_DIR}/{name}: InitAllyPriorities {what} the ally priorities this pack worked out for war3map.w3i from the \
                 players' start locations; the script goes in as the project has it (only the script W3Proj Studio wrote last \
                 is made again, by its save and by `w3proj pack`): Generate Map Script in W3Proj Studio replaces it"
            ));
        }
        encoded.insert(key, worked);
    }
    // After the ally priorities, which are about the project's own script.
    if let Some(script) = how.script {
        replace_script(&mut encoded, script)?;
    }
    for (dir, bytes) in chapters {
        let name = paths::to_archive_name(&dir);
        if encoded.keys().any(|k| k.eq_ignore_ascii_case(&name)) {
            return Err(Error::Project(format!(
                "{MAPS_DIR}/{dir} and {MAP_DIR}/{dir} both map to archive file {name}"
            )));
        }
        encoded.insert(name, bytes);
    }
    warnings.extend(chapter_warnings);
    listed.extend(chapter_listed);
    let count = encoded.len();
    Ok((build_archive_with(&manifest, &prefix, encoded, attributes)?, count, own_refs))
}

/// The version of a placement file (`war3map.doo`, `war3mapUnits.doo`: "W3do", then a u32).
pub(super) fn placement_version(bytes: &[u8]) -> Option<u32> {
    let head = bytes.get(..8)?;
    (&head[..4] == b"W3do").then(|| u32::from_le_bytes([head[4], head[5], head[6], head[7]]))
}

/// The war3map.w3i (its archive name and bytes) with `editorVersion` raised to
/// `REFORGED_SKIN_ID_EDITOR_VERSION`, when a `war3map.doo` or `war3mapUnits.doo` of version 13 (whose
/// entries carry a skin id) goes into the map with a lower one; `None` when nothing changes, or the
/// w3i can't be read back byte for byte (then it goes in as it is).
///
/// The World Editor reads those files' skin ids by the w3i's editorVersion: measured 2026-12-02 with
/// we-drive on MatrixPCDefense_v4.3 (w3i version 25, editorVersion 6059) as Studio's terrain save
/// writes it (both files upgraded to 13, as the editor's own save does: unitsversion.ts,
/// dooversion.ts), the editor crashed opening it; with either file alone too; with editorVersion
/// 6088 too, with 6089 it opened (tests/we-compare/v8-empty-skinids.json). The editor's own save writes
/// its build (7003) there.
pub(super) fn skin_editor_version_w3i(encoded: &BTreeMap<String, Vec<u8>>, codecs: &Registry) -> Option<(String, Vec<u8>)> {
    let skins = encoded.iter().any(|(k, v)| {
        (k.eq_ignore_ascii_case("war3map.doo") || k.eq_ignore_ascii_case("war3mapUnits.doo"))
            && placement_version(v).is_some_and(|version| version >= 13)
    });
    if !skins {
        return None;
    }
    let (key, bytes) = encoded.iter().find(|(k, _)| k.eq_ignore_ascii_case("war3map.w3i"))?;
    let def = allies::mapinfo_definition(codecs)?;
    let mut value = crate::format::decode(def, bytes).ok()?.value;
    if crate::format::encode(def, &value).ok()?.as_slice() != bytes.as_slice() {
        return None;
    }
    let editor = value.get("editorVersion")?.as_u64()?;
    if editor >= REFORGED_SKIN_ID_EDITOR_VERSION as u64 {
        return None;
    }
    value["editorVersion"] = serde_json::Value::from(REFORGED_SKIN_ID_EDITOR_VERSION);
    Some((key.clone(), crate::format::encode(def, &value).ok()?))
}

/// Whether a project's files (relative to `map/`) are a campaign's: it has campaign info.
pub(super) fn is_campaign_files(files: &BTreeMap<String, Vec<u8>>) -> bool {
    files.keys().any(|k| k.eq_ignore_ascii_case("war3campaign.w3f") || k.eq_ignore_ascii_case("war3campaign.w3f.json"))
}

/// Builds an extracted archive again in memory (chapter maps included).
pub(super) fn pack_extracted(ex: &Extracted, codecs: &Registry) -> Result<Vec<u8>> {
    let mut encoded = encode_files(&ex.files, &ex.manifest.pack.raw, codecs)?;
    for (dir, inner) in &ex.nested {
        encoded.insert(paths::to_archive_name(dir), pack_extracted(inner, codecs)?);
    }
    build_archive(&ex.manifest, &prefix_of(ex)?, encoded)
}

pub(super) fn prefix_of(ex: &Extracted) -> Result<Vec<u8>> {
    match &ex.raw_header {
        Some(raw) => Ok(raw.clone()),
        None => Ok(ex.manifest.map.as_ref().map(|m| m.to_bytes()).transpose()?.unwrap_or_default()),
    }
}

/// Packs the project's files as they are (the app drops unused strings in the project first), with
/// the ally priorities in war3map.w3i the World Editor's save works out (`allies`).
pub fn pack(project: &Path, output: Option<&Path>, codecs: &Registry) -> Result<PackReport> {
    pack_with(project, output, codecs, PackOptions::default())
}

/// Packs with the strings nothing refers to left out of war3map.wts, as the World Editor's save
/// and the app's packing drop them (`wts`); the project's files stay as they are. A campaign's
/// war3campaign.wts keeps what its own files and its chapter maps' refer to; each chapter map's
/// war3map.wts is pruned as a map's (`pack_bytes_with`).
pub fn pack_pruned(project: &Path, output: Option<&Path>, codecs: &Registry) -> Result<PackReport> {
    pack_with(project, output, codecs, PackOptions { prune: true, ..PackOptions::default() })
}

/// How `pack_with` packs. The default is `pack`.
#[derive(Debug, Clone, Copy, Default)]
pub struct PackOptions {
    /// As `pack_pruned`.
    pub prune: bool,
    /// The map (and its chapter maps) gets an (attributes) as a World Editor save has it: a CRC32 per block and no
    /// time stamps, so packing twice still gives the same bytes (`build_archive_with`).
    pub attributes: bool,
    /// The packed map's import list names the languages' string tables it doesn't name yet (`list_locale_tables`), its
    /// chapter maps' too; also when off, a project whose w3proj.toml says `[pack] list_locale_tables = true` gets it.
    pub list_locale_tables: bool,
}

pub fn pack_with(project: &Path, output: Option<&Path>, codecs: &Registry, options: PackOptions) -> Result<PackReport> {
    pack_to(project, output, codecs, options, None)
}

/// `pack_with`, with the map's own script replaced by `script` in the packed map only (`ScriptReplace`).
pub fn pack_with_script(project: &Path, output: &Path, codecs: &Registry, options: PackOptions, script: &ScriptReplace) -> Result<PackReport> {
    pack_to(project, Some(output), codecs, options, Some(script))
}

pub(super) fn pack_to(project: &Path, output: Option<&Path>, codecs: &Registry, options: PackOptions, script: Option<&ScriptReplace>) -> Result<PackReport> {
    let PackOptions { prune, attributes, list_locale_tables } = options;
    let manifest = Manifest::load_map(project, "pack")?;
    refuse_outside_links(project)?;
    let mut outcome = wts::PruneOutcome::default();
    // A chapter map packed on its own comes out as the campaign packs it (and the app exports it): pruned with its own
    // record. Its campaign's war3campaign.wts isn't in it, so what the chapter refers to there doesn't matter here.
    let mut warnings = Vec::new();
    let mut listed = Vec::new();
    let how = BuildOptions { attributes, list_locale_tables, script };
    let (bytes, count) = pack_bytes_with(project, codecs, prune.then_some(&mut outcome), &mut warnings, &mut listed, how)?;
    let output = match output {
        Some(o) => o.to_path_buf(),
        None => default_output(project, &manifest)?,
    };
    // Flushed to disk before it takes the old archive's place, under a hidden temporary name
    // (`crate::atomic`).
    write_atomic(&output, &bytes)?;
    Ok(PackReport {
        output,
        files: count,
        bytes: bytes.len(),
        strings: prune.then_some(outcome),
        warnings,
        listed_locale_tables: listed,
    })
}

/// One file of a packed map as the archive holds it (`pack_sizes`).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct PackedFile {
    /// Its archive name, `\` as the archive has it.
    pub name: String,
    /// The file's own size.
    pub size: u64,
    /// What it takes in the archive: its block, sector table included.
    pub packed: u64,
}

/// What a packed map weighs, file by file (`pack_sizes`).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct SizeReport {
    /// Largest packed size first.
    pub files: Vec<PackedFile>,
    /// What isn't a file's block: the map header and its padding, the archive header, the hash and block tables.
    /// `files` plus this are `total`.
    pub overhead: u64,
    /// The size of the packed map file: what `pack` writes for the same options.
    pub total: u64,
}

/// What `pack` would write for the project, in memory, and where its bytes go: each file's packed size as its block in
/// the archive holds it, and the rest as overhead. Writes nothing; the bytes are those of `pack_with` with the same
/// options (not pruned). A block no name is known for (the archive's own (listfile) doesn't name it) is listed as
/// `(unnamed block N)`.
pub fn pack_sizes(project: &Path, codecs: &Registry, options: PackOptions) -> Result<SizeReport> {
    let how = BuildOptions { attributes: options.attributes, list_locale_tables: options.list_locale_tables, script: None };
    let (bytes, _) = pack_bytes_with(project, codecs, None, &mut Vec::new(), &mut Vec::new(), how)?;
    size_report_of(bytes)
}

/// `pack_sizes` for an archive's bytes (a map with its header, as `pack` writes it).
pub fn size_report_of(bytes: Vec<u8>) -> Result<SizeReport> {
    let total = bytes.len() as u64;
    let archive = mpq::Archive::from_bytes(bytes)?;
    let mut names: BTreeMap<usize, String> = BTreeMap::new();
    let mut named = |name: &str| {
        if let Some(slot) = archive.find(name) {
            names.entry(slot.slot).or_insert_with(|| name.to_string());
        }
    };
    if let Ok(list) = archive.read("(listfile)") {
        for line in list.split(|&b| b == b'\n') {
            let line = line.strip_suffix(b"\r").unwrap_or(line);
            if !line.is_empty() {
                named(&mpq::name::decode_name(line));
            }
        }
    }
    named("(listfile)");
    named("(attributes)");
    let mut files = Vec::new();
    let mut seen = BTreeSet::new();
    for slot in archive.slots() {
        // Two names of one block count it once.
        if !seen.insert(slot.hash.block_index) {
            continue;
        }
        let name = names.get(&slot.slot).cloned().unwrap_or_else(|| format!("(unnamed block {})", slot.hash.block_index));
        files.push(PackedFile { name, size: u64::from(slot.block.file_size), packed: u64::from(slot.block.compressed_size) });
    }
    files.sort_by(|a, b| b.packed.cmp(&a.packed).then_with(|| a.name.cmp(&b.name)));
    let held: u64 = files.iter().map(|f| f.packed).sum();
    Ok(SizeReport { files, overhead: total.saturating_sub(held), total })
}
