//! An archive (or a map folder) into project form, in memory.

use super::*;

/// An archive's contents in project form, not yet on disk.
pub struct Extracted {
    pub manifest: Manifest,
    pub raw_header: Option<Vec<u8>>,
    /// project path (relative to `map/`) → bytes
    pub files: BTreeMap<String, Vec<u8>>,
    /// file name (relative to `unnamed/`) → bytes
    pub unnamed: BTreeMap<String, Vec<u8>>,
    /// Campaigns: chapter maps as projects (folder under `maps/` → contents). Maps that can't
    /// be unpacked completely stay files in `files`.
    pub nested: BTreeMap<String, Extracted>,
    pub report: UnpackReport,
}

pub fn extract(archive: &Archive, codecs: &Registry) -> Extracted {
    extract_with(archive, codecs, &[])
}

/// `extra`: more candidate names (e.g. the game's own file paths, which maps override).
pub fn extract_with(archive: &Archive, codecs: &Registry, extra: &[String]) -> Extracted {
    extract_archive(archive, codecs, extra, None, false)
}

/// As `extract`, and when files are left unnamed, as `extract_with` the names `more_names` gives, without decoding the
/// map's files again: the second name scan reads what the first decoded.
pub fn extract_more(archive: &Archive, codecs: &Registry, more_names: Option<&NameSource>) -> Extracted {
    extract_archive(archive, codecs, &[], more_names.map(|f| &**f as &dyn Fn() -> Vec<String>), false)
}

/// `chapter`: the archive is a campaign's chapter map, whose own map files stay files (`finish`). `more`: asked for
/// more candidate names (added to `extra`) when the scan leaves files unnamed; the scan then runs again with them.
pub(super) fn extract_archive(
    archive: &Archive,
    codecs: &Registry,
    extra: &[String],
    more: Option<&dyn Fn() -> Vec<String>>,
    chapter: bool,
) -> Extracted {
    let mut report = UnpackReport::default();
    let slots = archive.slots();
    // What the name scans decode, kept for the final pass: each block decodes (and is charged to the budget) once.
    let mut decoded = Decoded::new();
    let mut named = scan_names(archive, &slots, extra, &mut decoded);
    let more_extra: Vec<String>;
    let extra = match more {
        Some(more) if slots.iter().any(|s| !named.contains_key(&s.slot)) => {
            more_extra = extra.iter().cloned().chain(more()).collect();
            named = scan_names(archive, &slots, &more_extra, &mut decoded);
            &more_extra[..]
        }
        _ => extra,
    };

    let taken = raw_paths(named.values().filter(|n| !names::is_meta(n)));
    let mut files = BTreeMap::new();
    let mut unnamed = BTreeMap::new();
    let mut blocks = SharedBlocks::new(archive, &slots, decoded);
    for slot in slots.iter().copied() {
        let Some(name) = named.get(&slot.slot) else {
            let file = format!(
                "slot{:05}-{:08x}{:08x}.bin",
                slot.slot, slot.hash.hash_a, slot.hash.hash_b
            );
            match blocks.read(&slot, None) {
                Ok(bytes) => {
                    unnamed.insert(file.clone(), bytes);
                }
                Err(e) => report.errors.push((file.clone(), e.to_string())),
            }
            report.unnamed.push(file);
            continue;
        };
        // The archive's own bookkeeping isn't map data and isn't kept in the project: pack writes a
        // new (listfile) and leaves (attributes) and (signature) out (`build_archive`).
        if names::is_meta(name) {
            continue;
        }
        let bytes = match blocks.read(&slot, Some(name)) {
            Ok(b) => b,
            Err(e) => {
                report.errors.push((name.clone(), e.to_string()));
                continue;
            }
        };
        add_file(name, bytes, codecs, &taken, &mut files, &mut report);
    }
    drop(blocks);

    let prefix = archive.prefix();
    let settings = ArchiveSettings {
        sector_size_shift: archive.header().sector_size_shift,
        // Kept only when bigger than the table pack would make for these files anyway (the World Editor's are; a map
        // Studio packed has the smallest, and its project stays as it was). A protector's made-up size (not a power
        // of two, or absurd) isn't kept.
        hash_table_size: Some(archive.header().hash_table_entries).filter(|n| {
            let own = mpq::hash_table_size_for(archive.header().block_table_entries as usize, WriteOptions::default().min_hash_table_size);
            n.is_power_of_two() && *n <= 1 << 20 && *n > own
        }),
    };
    finish(files, unnamed, report, prefix, settings, codecs, extra, (!chapter).then(|| archive.decode_budget_left()))
}

/// A campaign's chapter map as an archive that may decode `left` bytes at most: what the campaign's decode budget has
/// left (and no more than a map of its size may), so many chapters can't each bring a budget of their own.
fn open_chapter(bytes: Vec<u8>, left: u64) -> mpq::Result<Archive> {
    let map = Archive::from_bytes(bytes)?;
    let own = map.decode_budget_left();
    Ok(map.with_decode_budget(own.min(left)))
}

/// Blocks as a read decoded them (or why it couldn't), by `block_key`.
type Decoded = BTreeMap<BlockKey, std::result::Result<Vec<u8>, String>>;

/// A block's bytes as `decoded` holds them, decoded (and charged to the archive's budget) on first use.
fn read_cached<'d>(archive: &Archive, decoded: &'d mut Decoded, slot: &mpq::Slot, name: Option<&str>) -> &'d std::result::Result<Vec<u8>, String> {
    decoded
        .entry(block_key(slot, name))
        .or_insert_with(|| archive.read_block(&slot.block, name).map_err(|e| e.to_string()))
}

/// The map's files by name (slot → name): the candidates (known names, `extra`, the map's lists) that exist, and the
/// names found in the files so named, repeated until nothing new turns up. Files are read through `decoded`.
fn scan_names(archive: &Archive, slots: &[mpq::Slot], extra: &[String], decoded: &mut Decoded) -> BTreeMap<usize, String> {
    // Collect candidate names, then keep those that exist.
    let mut candidates: BTreeSet<String> = names::KNOWN
        .iter()
        .chain(names::META_FILES)
        .map(|s| s.to_string())
        .chain(extra.iter().cloned())
        .collect();
    let read_named = |name: &str, decoded: &mut Decoded| -> Option<Vec<u8>> {
        let slot = archive.find(name)?;
        read_cached(archive, decoded, &slot, Some(name)).as_ref().ok().cloned()
    };
    if let Some(list) = read_named("(listfile)", decoded) {
        candidates.extend(names::parse_listfile(&list));
    }
    for imp in ["war3map.imp", "war3campaign.imp"] {
        if let Some(imp) = read_named(imp, decoded) {
            candidates.extend(names::parse_imp(&imp));
        }
    }

    // slot → name; repeat scanning newly found files until nothing new turns up.
    let mut named: BTreeMap<usize, String> = BTreeMap::new();
    let mut scanned: BTreeSet<usize> = BTreeSet::new();
    let mut tried: BTreeSet<String> = BTreeSet::new();
    let by_slot: BTreeMap<usize, mpq::Slot> = slots.iter().map(|s| (s.slot, *s)).collect();
    let total = slots.len();
    // Blocks already scanned: several names can point at one block (a crafted map's at a bomb), read once.
    let mut scanned_blocks: BTreeSet<BlockKey> = BTreeSet::new();
    // A second pass also reads the files still unnamed (their content doesn't need the name
    // unless encrypted): models list their textures, scripts their imports.
    for pass in 0..2 {
        if pass == 1 {
            if named.len() == total {
                break;
            }
            for slot in slots {
                if !named.contains_key(&slot.slot) && scanned_blocks.insert(block_key(slot, None)) {
                    if let Ok(bytes) = read_cached(archive, decoded, slot, None) {
                        names::scan_candidates(bytes, &mut candidates);
                    }
                }
            }
        }
        for _round in 0..4 {
            for c in std::mem::take(&mut candidates) {
                if !tried.insert(c.to_ascii_uppercase()) {
                    continue;
                }
                if let Some(slot) = archive.find(&c) {
                    named.entry(slot.slot).or_insert(c);
                }
            }
            if named.len() == total {
                break;
            }
            let pending: Vec<(usize, String)> = named
                .iter()
                .filter(|(s, _)| !scanned.contains(*s))
                .map(|(s, n)| (*s, n.clone()))
                .collect();
            if pending.is_empty() {
                break;
            }
            for (slot, name) in pending {
                scanned.insert(slot);
                let Some(slot) = by_slot.get(&slot) else { continue };
                if !scanned_blocks.insert(block_key(slot, Some(&name))) {
                    continue;
                }
                if let Ok(bytes) = read_cached(archive, decoded, slot, Some(&name)) {
                    if is_map_name(&name) {
                        scan_nested_map(archive, bytes.clone(), &mut candidates);
                    } else {
                        names::scan_candidates(bytes, &mut candidates);
                    }
                }
            }
        }
    }
    named
}

/// A block as one read decodes it: its index, and for an encrypted block the name it's decrypted with.
type BlockKey = (u32, Option<String>);

fn block_key(slot: &mpq::Slot, name: Option<&str>) -> BlockKey {
    let encrypted = slot.block.flags & mpq::flags::ENCRYPTED != 0;
    (slot.hash.block_index, name.filter(|_| encrypted).map(str::to_ascii_uppercase))
}

/// Reads the archive's blocks for the final pass, each block once: when several slots point at one block (a locale's
/// twin, or a crafted map's many names at one bomb), later slots get copies, and each copy is charged to the archive's
/// decode budget as a read would be. A block the name scan decoded (`scanned`) isn't read again: its first use takes
/// the scan's bytes, which were charged when they were read.
struct SharedBlocks<'a> {
    archive: &'a Archive,
    /// Slots still to read per block that more than one slot points at.
    users: BTreeMap<u32, usize>,
    decoded: Decoded,
    scanned: Decoded,
}

impl<'a> SharedBlocks<'a> {
    fn new(archive: &'a Archive, slots: &[mpq::Slot], scanned: Decoded) -> Self {
        let mut users: BTreeMap<u32, usize> = BTreeMap::new();
        for s in slots {
            *users.entry(s.hash.block_index).or_default() += 1;
        }
        users.retain(|_, n| *n > 1);
        SharedBlocks { archive, users, decoded: BTreeMap::new(), scanned }
    }

    /// The block's first read: the scan's bytes if it decoded them, else a read of the archive.
    fn first(&mut self, slot: &mpq::Slot, name: Option<&str>) -> std::result::Result<Vec<u8>, String> {
        match self.scanned.remove(&block_key(slot, name)) {
            Some(read) => read,
            None => self.archive.read_block(&slot.block, name).map_err(|e| e.to_string()),
        }
    }

    fn read(&mut self, slot: &mpq::Slot, name: Option<&str>) -> std::result::Result<Vec<u8>, String> {
        let Some(left) = self.users.get_mut(&slot.hash.block_index) else {
            return self.first(slot, name);
        };
        *left -= 1;
        let last = *left == 0;
        let key = block_key(slot, name);
        let Some(done) = self.decoded.get(&key) else {
            let read = self.first(slot, name);
            if !last {
                self.decoded.insert(key, read.clone());
            }
            return read;
        };
        let len = done.as_ref().map_or(0, |b| b.len() as u64);
        self.archive.charge_decoded(len).map_err(|e| e.to_string())?;
        if last {
            self.decoded.remove(&key).unwrap_or_else(|| Err(String::new()))
        } else {
            done.clone()
        }
    }
}

/// The project paths of the map files `names` as they are (raw), in lower case: a codec's output must not take one
/// (`add_file`).
pub(super) fn raw_paths<'a>(names: impl Iterator<Item = &'a String>) -> BTreeSet<String> {
    names.map(|n| paths::to_project_path(n).to_ascii_lowercase()).collect()
}

/// One named file of a map into the project's files, through the first codec that reads it back
/// to the same bytes (else raw). `taken`: `raw_paths` of all the map's files; a codec whose project path is one of them
/// (war3map.w3i's war3map.w3i.json when the map has a file of that name too, in any case) isn't used, so neither file
/// overwrites the other.
pub(super) fn add_file(
    name: &str,
    bytes: Vec<u8>,
    codecs: &Registry,
    taken: &BTreeSet<String>,
    files: &mut BTreeMap<String, Vec<u8>>,
    report: &mut UnpackReport,
) {
    let base_path = paths::to_project_path(name);
    if files.contains_key(&base_path) {
        return; // same file under another locale
    }
    let mut entry = FileEntry {
        archive_name: name.to_string(),
        project_path: base_path.clone(),
        size: bytes.len(),
        codec: None,
        note: None,
        info: Vec::new(),
    };
    let mut stored = None;
    for codec in codecs.for_archive_name(name).filter(|c| c.unpacks()) {
        if taken.contains(&format!("{base_path}{}", codec.suffix()).to_ascii_lowercase()) {
            entry.note = Some(format!("{}: the map has a file of its own named like its output", codec.id()));
            continue;
        }
        match codec.decode_with_notes(name, &bytes) {
            Ok((decoded, info)) => match codec.encode(name, &decoded) {
                Ok(re) if re == bytes => {
                    entry.project_path = format!("{base_path}{}", codec.suffix());
                    entry.codec = Some(codec.id().to_string());
                    entry.note = None;
                    entry.info = info;
                    stored = Some(decoded);
                    break;
                }
                Ok(_) => entry.note = Some(format!("{}: round trip differs", codec.id())),
                Err(e) => entry.note = Some(format!("{}: {e}", codec.id())),
            },
            Err(e) => entry.note = Some(format!("{}: {e}", codec.id())),
        }
    }
    files.insert(entry.project_path.clone(), stored.unwrap_or(bytes));
    report.files.push(entry);
}

/// The map's war3map.wtg and war3map.wct (raw among `files`) as the folders of `map/triggers/`
/// (`crate::trigger_layout::split_map`, which checks that they come back byte for byte), read with the game's
/// TriggerData. When they can't be (no TriggerData, a function it doesn't know, only one of the two files, a file of the
/// map's own under `triggers\`, something the layout can't hold), both stay raw and their report entries say why.
pub(super) fn split_triggers(files: &mut BTreeMap<String, Vec<u8>>, report: &mut UnpackReport, codecs: &Registry) {
    use crate::trigger_layout as tl;
    let key = |name: &str| files.keys().find(|k| k.eq_ignore_ascii_case(name)).cloned();
    let (wtg_key, wct_key) = (key(tl::WTG), key(tl::WCT));
    let split = match (&wtg_key, &wct_key) {
        (None, None) => return,
        (Some(_), None) => Err(format!("the map has no {}", tl::WCT)),
        (None, Some(_)) => Err(format!("the map has no {}", tl::WTG)),
        (Some(wtg), Some(wct)) => {
            if let Some(own) = tl::FOLDER.first_in(files) {
                Err(format!("the map has a file of its own under {}\\ ({own})", tl::DIR))
            } else {
                match codecs.trigger_data() {
                    None => Err("the game's TriggerData.txt isn't available".into()),
                    Some(data) => tl::split_map(&files[wtg], &files[wct], &data, tl::language(files, codecs)).map_err(|e| e.to_string()),
                }
            }
        }
    };
    let ours = |e: &FileEntry| [&wtg_key, &wct_key].iter().any(|k| k.as_deref() == Some(e.project_path.as_str()));
    match split {
        Ok(layout) => {
            for e in report.files.iter_mut().filter(|e| ours(e)) {
                e.codec = Some(tl::CODEC_ID.to_string());
                e.project_path = tl::ROOT_FILE.to_string();
                e.note = None;
            }
            for k in [&wtg_key, &wct_key].into_iter().flatten() {
                files.remove(k);
            }
            files.extend(layout);
        }
        Err(why) => {
            for e in report.files.iter_mut().filter(|e| ours(e)) {
                e.note = Some(format!("{}: {why}", tl::CODEC_ID));
            }
        }
    }
}

/// The map's object data (as the codec unpacked it among `files`) cut into `map/objects/`
/// (`crate::object_layout::split_flat`, which checks that each kind comes back byte for byte). A kind that can't go
/// into the layout stays as its packed files, raw, and their report entries say why.
pub(super) fn split_objects(files: &mut BTreeMap<String, Vec<u8>>, report: &mut UnpackReport) {
    use crate::object_layout as ol;
    let prefix = ol::Prefix::of_files(files);
    let split = ol::split_flat(files, prefix);
    for k in &split.taken {
        files.remove(k);
        for e in report.files.iter_mut().filter(|e| e.project_path == *k) {
            e.codec = Some(ol::CODEC_ID.to_string());
            e.project_path = ol::ROOT_FILE.to_string();
            e.note = None;
        }
    }
    files.extend(split.layout);
    for (kind, why) in split.kept {
        for h in 0..2 {
            let name = prefix.packed(kind, h);
            let json = format!("{name}.json");
            let note = format!("{}: {why}", ol::CODEC_ID);
            if let Some(bytes) = files.remove(&json) {
                match crate::objdata::from_json(&bytes, kind.levels) {
                    Ok(bin) => {
                        files.insert(name.clone(), bin);
                        for e in report.files.iter_mut().filter(|e| e.project_path == json) {
                            e.codec = None;
                            e.project_path = name.clone();
                            e.note = Some(note.clone());
                        }
                    }
                    Err(_) => {
                        files.insert(json, bytes);
                    }
                }
            } else {
                for e in report.files.iter_mut().filter(|e| e.project_path == name && e.note.is_none()) {
                    e.note = Some(note.clone());
                }
            }
        }
    }
}

/// What follows reading a map's files: the trigger folders, chapter maps as projects, raw marks,
/// the header and the manifest. `prefix`: the bytes before the archive. `chapters`: what a campaign's chapter maps may
/// decode in all; None: these are a chapter map's files, whose own map files stay files (only a crafted chapter has any;
/// each nesting would be a level of recursion more).
#[allow(clippy::too_many_arguments)]
pub(super) fn finish(
    mut files: BTreeMap<String, Vec<u8>>,
    unnamed: BTreeMap<String, Vec<u8>>,
    mut report: UnpackReport,
    prefix: &[u8],
    archive: ArchiveSettings,
    codecs: &Registry,
    extra: &[String],
    chapters: Option<u64>,
) -> Extracted {
    // Empty v8 placement files fit both skinIds=false and skinIds=true; resolve from war3map.w3i.
    let mut w3i = None;
    for entry in &mut report.files {
        if entry.codec.is_none() || placed_list_key(&entry.archive_name).is_none() {
            continue;
        }
        let Some(mut bytes) = files.get(&entry.project_path).cloned() else {
            continue;
        };
        let status = *w3i.get_or_insert_with(|| w3i_skin_status_in_map(&files, &report.errors, codecs));
        if let Some(note) = resolve_empty_v8_skin_ids(&entry.archive_name, &mut bytes, || status, codecs, None) {
            files.insert(entry.project_path.clone(), bytes);
            entry.info.retain(|n| !n.starts_with("variants skinIds="));
            entry.info.push(note);
        }
    }

    split_triggers(&mut files, &mut report, codecs);
    split_objects(&mut files, &mut report);

    // Chapter maps of a campaign become projects of their own (if they unpack completely).
    let mut nested = BTreeMap::new();
    let is_campaign = files.contains_key("war3campaign.w3f") || files.keys().any(|k| k.starts_with("war3campaign.w3f."));
    if let Some(mut left) = chapters.filter(|_| is_campaign) {
        for entry in report.files.iter_mut().filter(|e| e.codec.is_none() && is_map_name(&e.archive_name)) {
            let Some(bytes) = files.get(&entry.project_path) else { continue };
            let Ok(inner) = open_chapter(bytes.clone(), left) else { continue };
            let before = inner.decode_budget_left();
            let ex = extract_archive(&inner, codecs, extra, None, true);
            left -= before - inner.decode_budget_left();
            if !ex.report.is_complete() {
                let budget = mpq::Error::Limit(mpq::BUDGET_USED_UP).to_string();
                entry.note = Some(if ex.report.errors.iter().any(|(_, e)| *e == budget) {
                    format!("chapter map kept packed: {budget}")
                } else {
                    "chapter map kept packed: not all of its files could be named".into()
                });
                continue;
            }
            files.remove(&entry.project_path);
            let dir = entry.project_path.clone();
            entry.project_path = format!("../{MAPS_DIR}/{dir}");
            entry.codec = Some("map project".into());
            nested.insert(dir, ex);
        }
    }

    // A raw file whose path looks like a codec output must be marked raw (and the map's own file named like the trigger
    // layout's root file, which is the layout's only when it isn't raw, and the map's own files where the object layout
    // keeps its files: the layout's are those that aren't raw).
    let mut raw = Vec::new();
    for e in &report.files {
        if e.codec.is_none()
            && (codecs.for_project_path(&e.project_path).is_some()
                || e.project_path == crate::trigger_layout::ROOT_FILE
                || crate::object_layout::layout_path(&e.project_path).is_some())
        {
            raw.push(e.project_path.clone());
        }
    }

    let header = MapHeader::parse(prefix);
    let exact = header.as_ref().is_some_and(|h| h.to_bytes().ok().as_deref() == Some(prefix));
    let raw_header = (!prefix.is_empty() && !exact).then(|| prefix.to_vec());

    let manifest = Manifest {
        format: FORMAT_VERSION,
        map: header,
        archive,
        pack: PackSettings { output: None, raw, list_locale_tables: false },
        project: ProjectSettings::default(),
    };
    Extracted {
        manifest,
        raw_header,
        files,
        unnamed,
        nested,
        report,
    }
}

/// A map saved as a folder (the World Editor's "Warcraft III Scenario Folder": loose `war3map.*`
/// files, imports in subfolders) in project form, like `extract` of the packed map. The folder has
/// no map header (as maps of World Editor 3.0.1 and Studio's new maps) and no archive settings
/// (the default sector size). Symbolic links aren't followed; chapter maps saved as folders inside
/// a campaign folder are reported unreadable.
pub fn extract_dir(dir: &Path, codecs: &Registry) -> Result<Extracted> {
    let has = |name: &str| dir.join(name).is_file();
    if !has("war3map.w3i") && !has("war3campaign.w3f") {
        return Err(Error::Project(format!(
            "{} is no map folder (it has no war3map.w3i or war3campaign.w3f)",
            dir.display()
        )));
    }
    if there(&dir.join(MANIFEST))? {
        return Err(Error::Project(format!("{} is a project, not a map folder", dir.display())));
    }
    let mut report = UnpackReport::default();
    let mut files = BTreeMap::new();
    let mut stack = vec![(dir.to_path_buf(), String::new())];
    let mut found: Vec<(String, PathBuf)> = Vec::new();
    while let Some((at, prefix)) = stack.pop() {
        for entry in fs::read_dir(&at)? {
            let entry = entry?;
            let kind = entry.file_type()?;
            let file = entry.file_name().to_string_lossy().into_owned();
            let name = format!("{prefix}{file}");
            if kind.is_symlink() {
                report.errors.push((name, "a symbolic link (not followed)".into()));
            } else if kind.is_dir() && is_map_name(&file) {
                report.errors.push((name, "a chapter map saved as a folder (not read)".into()));
            } else if kind.is_dir() {
                stack.push((entry.path(), format!("{name}\\")));
            } else if !names::is_meta(&name) {
                found.push((name, entry.path()));
            }
        }
    }
    found.sort();
    let taken = raw_paths(found.iter().map(|(name, _)| name));
    let mut size = 0;
    for (name, path) in found {
        match fs::read(&path) {
            Ok(bytes) => {
                size += bytes.len() as u64;
                add_file(&name, bytes, codecs, &taken, &mut files, &mut report);
            }
            Err(e) => report.errors.push((name, e.to_string())),
        }
    }
    // Chapter maps may decode what those of a packed campaign of this size may.
    Ok(finish(files, BTreeMap::new(), report, &[], ArchiveSettings::default(), codecs, &[], Some(mpq::decode_budget(size))))
}

pub(super) fn is_map_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".w3x") || lower.ends_with(".w3m")
}

/// A campaign's chapter map: the files it names (scripts, object data, its own list) are often
/// imports of the campaign, which may have no list of its own. What it decodes is charged to `campaign`'s budget.
fn scan_nested_map(campaign: &Archive, bytes: Vec<u8>, out: &mut BTreeSet<String>) {
    let Ok(map) = open_chapter(bytes, campaign.decode_budget_left()) else {
        return;
    };
    let before = map.decode_budget_left();
    let mut inner: BTreeSet<String> = names::KNOWN.iter().map(|s| s.to_string()).collect();
    if let Ok(list) = map.read("(listfile)") {
        let list = names::parse_listfile(&list);
        out.extend(list.iter().cloned());
        inner.extend(list);
    }
    for name in inner {
        if let Ok(b) = map.read(&name) {
            names::scan_candidates(&b, out);
        }
    }
    // Never refused: `map` had no more than the campaign has left.
    let _ = campaign.charge_decoded(before - map.decode_budget_left());
}
