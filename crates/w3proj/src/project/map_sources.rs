//! The map files a project is known as, for telling which replays were played on it: `[[replay.maps]]` in `w3proj.toml`.
//!
//! A replay names its map by the map file's SHA-1 (in its settings), by its MD5 (a NetEase `.nwg`'s map path) or by
//! its file name. A map Studio packs differs byte-wise from the file it was imported from, so the import source's
//! identity is recorded at the import (`UnpackOptions::record_source`), and the person can add more: another map file
//! ("Replay: This Project Is Also Map…") or a group of replays' map name or MD5 (the folder report's "…and remember").
//!
//! Why the manifest: these are facts about the project the whole team shares (a teammate's replays match too), and
//! `w3proj.toml` is versioned with the project and already holds what came from the imported map (its header, the hash
//! table size). `.w3proj/` and `build/` are local. The section is not one of the keys `Manifest` owns
//! (`manifest_text::OWNED`): a save of the manifest, by this version or an older one, leaves it as it is, byte for byte,
//! and an older version reading the manifest passes over a table it doesn't know. It never goes into a packed map (pack
//! reads `map/`). This module alone edits it, in place (`toml_edit`): comments and the rest of the file stay.

use std::fs;
use std::path::Path;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use toml_edit::{ArrayOfTables, DocumentMut, Item, Table};

use super::{write_atomic, MANIFEST, MAP_DIR};
use crate::{Error, Result};

/// The table and its array: `[[replay.maps]]`.
pub const SECTION: &str = "replay";
pub const LIST: &str = "maps";

/// How an identity came in: the map file the project was imported or synced from, a map file the person added, or a
/// replay group's name or hash the person had remembered.
pub const FROM_IMPORT: &str = "import";
pub const FROM_ADDED: &str = "added";
pub const FROM_REMEMBERED: &str = "remembered";

/// One identity: a map file's (file name, size, SHA-1, MD5) or a map name a replay names its map by (`name`, as the
/// folder report groups by it: the file name, lower case, without `.w3x`/`.w3m`). `date`: when it was recorded (UTC).
/// `map_digest`: the project's `map/` folder then ([`map_digest`]): when it differs now, the project's map changed
/// since, and the replays' orders may point at places that moved.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct MapSource {
    pub from: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha1: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub md5: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub map_digest: Option<String>,
}

impl MapSource {
    /// Whether `other` names the same map: the same SHA-1, the same MD5, or (neither having a hash) the same name.
    fn same_map(&self, other: &MapSource) -> bool {
        let eq = |a: &Option<String>, b: &Option<String>| a.as_deref().is_some_and(|a| b.as_deref() == Some(a));
        eq(&self.sha1, &other.sha1) || eq(&self.md5, &other.md5) || (self.sha1.is_none() && self.md5.is_none() && other.sha1.is_none() && other.md5.is_none() && eq(&self.name, &other.name))
    }

    /// What is wrong with it, if anything: hashes not hex of the right length, nothing a replay could name.
    fn problem(&self) -> Option<String> {
        let hex = |h: &Option<String>, n: usize| h.as_deref().is_none_or(|h| h.len() == n && h.bytes().all(|c| c.is_ascii_hexdigit()));
        if !hex(&self.sha1, 40) {
            return Some("sha1 is not 40 hex digits".into());
        }
        if !hex(&self.md5, 32) {
            return Some("md5 is not 32 hex digits".into());
        }
        if self.sha1.is_none() && self.md5.is_none() && self.name.as_deref().is_none_or(str::is_empty) {
            return Some("it names no map (no sha1, md5 or name)".into());
        }
        None
    }

    fn lowered(mut self) -> MapSource {
        for v in [&mut self.sha1, &mut self.md5, &mut self.name].into_iter().flatten() {
            *v = v.to_ascii_lowercase();
        }
        self
    }

    fn to_table(&self) -> Table {
        let mut t = Table::new();
        t.insert("from", toml_edit::value(self.from.as_str()));
        let mut put = |k: &str, v: &Option<String>| {
            if let Some(v) = v {
                t.insert(k, toml_edit::value(v.as_str()));
            }
        };
        put("file", &self.file);
        put("name", &self.name);
        put("sha1", &self.sha1);
        put("md5", &self.md5);
        put("date", &self.date);
        put("map_digest", &self.map_digest);
        if let Some(size) = self.size {
            t.insert("size", toml_edit::value(i64::try_from(size).unwrap_or(i64::MAX)));
        }
        t
    }
}

/// The identities recorded, and the entries passed over (the reason each); none when the manifest has no section.
#[derive(Debug, Default, Serialize, PartialEq)]
pub struct Listed {
    pub maps: Vec<MapSource>,
    pub problems: Vec<String>,
}

fn manifest_text(project: &Path) -> Result<String> {
    let path = project.join(MANIFEST);
    let bytes = fs::read(&path).map_err(|e| Error::Project(format!("cannot read {}: {e}", path.display())))?;
    String::from_utf8(bytes).map_err(|_| Error::Project(format!("{}: not UTF-8 text", path.display())))
}

/// The identities `project` records. An entry that doesn't read (a value of the wrong kind, a hash that isn't one) is
/// passed over and said in `problems`, never dropped from the file. A manifest that can't be read or isn't TOML is an
/// error: it is not the same as one with no identities.
pub fn list(project: &Path) -> Result<Listed> {
    let text = manifest_text(project)?;
    let doc: toml::Table = toml::from_str(text.trim_start_matches('\u{feff}')).map_err(|e| Error::Project(format!("{MANIFEST}: {e}")))?;
    let mut out = Listed::default();
    let Some(section) = doc.get(SECTION) else { return Ok(out) };
    let Some(maps) = section.as_table().map(|t| t.get(LIST)) else {
        out.problems.push(format!("[{SECTION}] is not a table"));
        return Ok(out);
    };
    let Some(maps) = maps else { return Ok(out) };
    let Some(maps) = maps.as_array() else {
        out.problems.push(format!("{SECTION}.{LIST} is not a list of tables"));
        return Ok(out);
    };
    for (i, m) in maps.iter().enumerate() {
        match m.clone().try_into::<MapSource>() {
            Ok(s) => match s.problem() {
                None => out.maps.push(s.lowered()),
                Some(why) => out.problems.push(format!("{SECTION}.{LIST} entry {}: {why}", i + 1)),
            },
            Err(e) => out.problems.push(format!("{SECTION}.{LIST} entry {}: {}", i + 1, e.message())),
        }
    }
    Ok(out)
}

/// Adds and removes don't overlap (one read-change-write at a time in this process).
static EDIT: Mutex<()> = Mutex::new(());

/// Edits the manifest's `[[replay.maps]]`: `change` gets the array (made when there is none) and says whether it
/// changed it. The file is written only then, in one step; an empty array goes again with a `[replay]` it leaves empty.
/// A manifest that isn't TOML, or whose section is something else, is an error and stays as it is.
fn edit(project: &Path, change: impl FnOnce(&mut ArrayOfTables) -> bool) -> Result<bool> {
    let _one = EDIT.lock().unwrap_or_else(|e| e.into_inner());
    let path = project.join(MANIFEST);
    let kept = |why: String| Error::Project(format!("{}: {why}; it is kept as it is", path.display()));
    let text = manifest_text(project)?;
    let (bom, body) = match text.strip_prefix('\u{feff}') {
        Some(rest) => ("\u{feff}", rest),
        None => ("", text.as_str()),
    };
    let mut doc: DocumentMut = body.parse().map_err(|e: toml_edit::TomlError| kept(e.to_string()))?;
    let made_section = !doc.contains_key(SECTION);
    if made_section {
        let mut t = Table::new();
        t.set_implicit(true);
        doc.insert(SECTION, Item::Table(t));
    }
    let section = doc[SECTION].as_table_mut().ok_or_else(|| kept(format!("[{SECTION}] is not a table")))?;
    let made_list = !section.contains_key(LIST);
    if made_list {
        section.insert(LIST, Item::ArrayOfTables(ArrayOfTables::new()));
    }
    let maps = section.get_mut(LIST).and_then(Item::as_array_of_tables_mut).ok_or_else(|| kept(format!("{SECTION}.{LIST} is not a list of tables ([[{SECTION}.{LIST}]])")))?;
    if !change(maps) {
        return Ok(false);
    }
    if maps.is_empty() {
        section.remove(LIST);
        if section.is_empty() {
            doc.remove(SECTION);
        }
    }
    write_atomic(&path, format!("{bom}{doc}").as_bytes())?;
    Ok(true)
}

/// Adds `source` (hashes and name in lower case). False when an identity of the same map is there already (the same
/// SHA-1 or MD5, or the same name): nothing is written.
pub fn add(project: &Path, source: MapSource) -> Result<bool> {
    let source = source.lowered();
    if let Some(why) = source.problem() {
        return Err(Error::Project(format!("not recorded: {why}")));
    }
    let have = list(project)?;
    if have.maps.iter().any(|m| m.same_map(&source)) {
        return Ok(false);
    }
    edit(project, |maps| {
        maps.push(source.to_table());
        true
    })
}

/// Removes the entries that name the map `source` names the way it does (the same `from`, SHA-1, MD5 and name, case
/// aside). False when none does.
pub fn remove(project: &Path, source: &MapSource) -> Result<bool> {
    let want = source.clone().lowered();
    edit(project, |maps| {
        let before = maps.len();
        maps.retain(|t| {
            let got = |k: &str| t.get(k).and_then(Item::as_str).map(str::to_ascii_lowercase);
            let same = t.get("from").and_then(Item::as_str) == Some(want.from.as_str()) && got("sha1") == want.sha1 && got("md5") == want.md5 && got("name") == want.name;
            !same
        });
        maps.len() != before
    })
}

/// The identity of the map file at `file`, recorded as `from` now, with the project's map digest.
pub fn of_file(project: &Path, file: &Path, from: &str) -> Result<MapSource> {
    let meta = fs::metadata(file).map_err(|e| Error::Project(format!("{}: {e}", file.display())))?;
    if !meta.is_file() {
        return Err(Error::Project(format!("{} is not a map file", file.display())));
    }
    let h = crate::replay::file_hashes(file).map_err(Error::Project)?.ok_or_else(|| Error::Project(format!("{}: no file there", file.display())))?;
    Ok(MapSource {
        from: from.into(),
        file: file.file_name().map(|n| n.to_string_lossy().into_owned()),
        size: Some(meta.len()),
        sha1: Some(h.sha1),
        md5: Some(h.md5),
        name: None,
        date: Some(utc_now()),
        map_digest: map_digest(project)?,
    })
}

/// Records the map file `map` a project was imported or synced from (`UnpackOptions::record_source`). False when
/// the project knows that file already.
pub fn record_import(project: &Path, map: &Path) -> Result<bool> {
    add(project, of_file(project, map, FROM_IMPORT)?)
}

/// A fingerprint of the project's map as its files are: the SHA-1 over every file under `map/` (its path from there,
/// with `/`, its length and its bytes, in path order). None for a project with no `map/` (a campaign). Symbolic links
/// aren't followed.
pub fn map_digest(project: &Path) -> Result<Option<String>> {
    let root = project.join(MAP_DIR);
    match fs::symlink_metadata(&root) {
        Ok(m) if m.is_dir() => {}
        Ok(_) => return Ok(None),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    }
    let mut files = Vec::new();
    let mut todo = vec![(root, String::new())];
    while let Some((dir, rel)) = todo.pop() {
        for e in fs::read_dir(&dir)? {
            let e = e?;
            let name = e.file_name().to_string_lossy().into_owned();
            let at = if rel.is_empty() { name } else { format!("{rel}/{name}") };
            let kind = e.file_type()?;
            if kind.is_dir() {
                todo.push((e.path(), at));
            } else if kind.is_file() {
                files.push((at, e.path()));
            }
        }
    }
    files.sort();
    let mut h = crate::digest::Sha1::default();
    let mut buf = vec![0u8; 1 << 20];
    for (rel, path) in files {
        let mut f = fs::File::open(&path)?;
        let len = f.metadata()?.len();
        h.update(rel.as_bytes());
        h.update(&[0]);
        h.update(&len.to_le_bytes());
        loop {
            let n = match std::io::Read::read(&mut f, &mut buf) {
                Ok(0) => break,
                Ok(n) => n,
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(e) => return Err(e.into()),
            };
            h.update(&buf[..n]);
        }
    }
    Ok(Some(crate::digest::hex(&h.finish())))
}

/// Now in UTC as `YYYY-MM-DDTHH:MM:SSZ`.
pub fn utc_now() -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    utc_text(secs)
}

/// Seconds since 1970 in UTC as `YYYY-MM-DDTHH:MM:SSZ` (the civil calendar from days, Howard Hinnant's method).
fn utc_text(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rest = secs % 86_400;
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rest / 3600, rest % 3600 / 60, rest % 60)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("w3proj-map-sources-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(d.join(MAP_DIR)).unwrap();
        d
    }

    fn hashed(name: &str, sha1: char, md5: char) -> MapSource {
        MapSource { from: FROM_ADDED.into(), file: Some(name.into()), size: Some(5), sha1: Some(sha1.to_string().repeat(40)), md5: Some(md5.to_string().repeat(32)), ..Default::default() }
    }

    #[test]
    fn dates_are_utc_text() {
        assert_eq!(utc_text(0), "1970-01-01T00:00:00Z");
        assert_eq!(utc_text(951_782_400), "2000-02-29T00:00:00Z");
        assert_eq!(utc_text(1_797_081_661), "2026-12-12T13:21:01Z");
    }

    /// A manifest without the section: listed as none, and Manifest's own save leaves it byte for byte (as an older
    /// version's would a manifest with it).
    #[test]
    fn add_list_remove_keep_the_rest_of_the_manifest() {
        let d = scratch("edit");
        let text = "# mine\nformat = 1 # the format\n\n[archive]\nsector_size_shift = 3\n\n[pack]\n\n[checks]\ndisable = [\"a\"]\n";
        fs::write(d.join(MANIFEST), text).unwrap();
        assert_eq!(list(&d).unwrap(), Listed::default());
        // Control: the manifest's own save leaves this text as it is.
        super::super::Manifest::load(&d).unwrap().save(&d).unwrap();
        assert_eq!(fs::read_to_string(d.join(MANIFEST)).unwrap(), text);
        let a = hashed("A.w3x", 'a', 'b');
        assert!(add(&d, a.clone()).unwrap());
        let after = fs::read_to_string(d.join(MANIFEST)).unwrap();
        assert!(after.starts_with(text), "{after}");
        assert!(after.contains("[[replay.maps]]") && !after.contains("\n[replay]\n"), "{after}");
        // The same map again (by its SHA-1) isn't added twice; another is.
        assert!(!add(&d, MapSource { file: Some("Other name.w3x".into()), ..a.clone() }).unwrap());
        let name = MapSource { from: FROM_REMEMBERED.into(), name: Some("Tide".into()), ..Default::default() };
        assert!(add(&d, name.clone()).unwrap());
        let got = list(&d).unwrap();
        assert_eq!(got.maps.len(), 2);
        assert_eq!(got.maps[1].name.as_deref(), Some("tide"));
        // The manifest's own save (Studio's or an older version's struct) leaves the section as it is.
        let before = fs::read(d.join(MANIFEST)).unwrap();
        let m = super::super::Manifest::load(&d).unwrap();
        m.save(&d).unwrap();
        assert_eq!(fs::read(d.join(MANIFEST)).unwrap(), before);
        // Removing both gives the manifest back as it was.
        assert!(remove(&d, &name).unwrap());
        assert!(!remove(&d, &name).unwrap(), "removed already");
        assert!(remove(&d, &a).unwrap());
        assert_eq!(fs::read_to_string(d.join(MANIFEST)).unwrap(), text);
        let _ = fs::remove_dir_all(&d);
    }

    /// A bad entry is passed over and said, and stays in the file; a manifest that isn't TOML is an error, not "none".
    #[test]
    fn a_bad_entry_is_said_and_an_unreadable_manifest_is_an_error() {
        let d = scratch("bad");
        let text = "format = 1\n[[replay.maps]]\nfrom = \"added\"\nsha1 = \"xyz\"\n[[replay.maps]]\nfrom = \"added\"\nsize = \"big\"\nmd5 = \"0123456789abcdef0123456789ABCDEF\"\n[[replay.maps]]\nfrom = \"remembered\"\nname = \"Tide\"\n";
        fs::write(d.join(MANIFEST), text).unwrap();
        let got = list(&d).unwrap();
        assert_eq!(got.maps.len(), 1, "{got:?}");
        assert_eq!(got.problems.len(), 2, "{got:?}");
        assert!(got.problems[0].contains("entry 1") && got.problems[0].contains("sha1"), "{got:?}");
        assert!(add(&d, MapSource { from: FROM_REMEMBERED.into(), name: Some("other".into()), ..Default::default() }).unwrap());
        let after = fs::read_to_string(d.join(MANIFEST)).unwrap();
        assert!(after.starts_with(text), "the entries that don't read stay: {after}");
        // Control: the entry that reads is matched by name.
        assert_eq!(list(&d).unwrap().maps[0].name.as_deref(), Some("tide"));
        fs::write(d.join(MANIFEST), "format = = 1").unwrap();
        assert!(list(&d).is_err());
        assert!(add(&d, hashed("A.w3x", 'a', 'b')).is_err());
        assert_eq!(fs::read_to_string(d.join(MANIFEST)).unwrap(), "format = = 1", "kept as it is");
        fs::write(d.join(MANIFEST), "format = 1\nreplay = 3\n").unwrap();
        assert!(list(&d).unwrap().problems[0].contains("not a table"));
        assert!(add(&d, hashed("A.w3x", 'a', 'b')).is_err());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn a_file_is_recorded_with_its_hashes_and_the_maps_digest() {
        let d = scratch("file");
        fs::write(d.join(MANIFEST), "format = 1\n").unwrap();
        fs::write(d.join(MAP_DIR).join("war3map.j"), "a").unwrap();
        let map = d.join("Some Map.w3x");
        fs::write(&map, b"abc").unwrap();
        assert!(record_import(&d, &map).unwrap());
        let got = &list(&d).unwrap().maps[0];
        assert_eq!(got.from, FROM_IMPORT);
        assert_eq!(got.file.as_deref(), Some("Some Map.w3x"));
        assert_eq!(got.size, Some(3));
        assert_eq!(got.sha1.as_deref(), Some("a9993e364706816aba3e25717850c26c9cd0d89d"));
        assert_eq!(got.md5.as_deref(), Some("900150983cd24fb0d6963f7d28e17f72"));
        assert!(got.date.as_deref().is_some_and(|t| t.len() == 20 && t.ends_with('Z')));
        let digest = map_digest(&d).unwrap();
        assert_eq!(got.map_digest, digest);
        // The digest follows the map's files: a change changes it, the same bytes again give it back.
        fs::write(d.join(MAP_DIR).join("war3map.j"), "b").unwrap();
        assert_ne!(map_digest(&d).unwrap(), digest);
        fs::write(d.join(MAP_DIR).join("war3map.j"), "a").unwrap();
        assert_eq!(map_digest(&d).unwrap(), digest);
        // No map/: none. A file that isn't there: an error.
        fs::remove_dir_all(d.join(MAP_DIR)).unwrap();
        assert_eq!(map_digest(&d).unwrap(), None);
        assert!(of_file(&d, &d.join("gone.w3x"), FROM_ADDED).is_err());
        let _ = fs::remove_dir_all(&d);
    }
}
