//! `w3proj.toml` and the reports of an unpack.

use super::*;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Manifest {
    pub format: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub map: Option<MapHeader>,
    #[serde(default)]
    pub archive: ArchiveSettings,
    #[serde(default)]
    pub pack: PackSettings,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArchiveSettings {
    pub sector_size_shift: u16,
    /// The hash table size of the map this was unpacked from: pack makes its table at least this big, so the packed
    /// map is about the size the World Editor's save was (a table holds 16 bytes a slot; the editor's are often far
    /// bigger than the files need). Without it the table is the smallest that fits the files.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hash_table_size: Option<u32>,
}

impl Default for ArchiveSettings {
    fn default() -> Self {
        ArchiveSettings {
            sector_size_shift: 3,
            hash_table_size: None,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PackSettings {
    /// Default output path for `pack`, relative to the project.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output: Option<String>,
    /// Project paths that must be packed as-is even if a codec suffix
    /// matches them (e.g. an imported file really named `x.w3u.json`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub raw: Vec<String>,
    /// `list_locale_tables = true`: the packed map's import list names every language's string table
    /// (`_Locales\deDE.w3mod\war3map.wts`) it doesn't name yet, so a World Editor save keeps them (`list_locale_tables`);
    /// the project's own import list stays as it is. Off by default: Blizzard's maps don't list theirs.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub list_locale_tables: bool,
}

impl Manifest {
    pub fn load(project: &Path) -> Result<Manifest> {
        let text = fs::read_to_string(project.join(MANIFEST))
            .map_err(|e| Error::Project(format!("cannot read {MANIFEST}: {e}")))?;
        toml::from_str(&text).map_err(|e| Error::Project(format!("{MANIFEST}: {e}")))
    }

    /// Writes the manifest. One that is there is edited in place: only the keys Studio owns change,
    /// the user's comments and other keys stay, and nothing is written when the values are the same.
    /// One that is there but can't be read as TOML is an error and stays as it is.
    pub fn save(&self, project: &Path) -> Result<()> {
        let body = toml::to_string_pretty(self).map_err(|e| Error::Project(e.to_string()))?;
        let fresh = format!("# w3proj project manifest. Pack with `w3proj pack`.\n{body}");
        let path = project.join(MANIFEST);
        let kept = |why: String| Error::Project(format!("{}: {why}; it is kept as it is", path.display()));
        let text = match fs::read(&path) {
            Ok(bytes) => {
                let old = String::from_utf8(bytes).map_err(|_| kept("not UTF-8 text".into()))?;
                // A byte order mark (Notepad's) stays where it is: the TOML parser skips it, its
                // output wouldn't have it.
                let (bom, old) = match old.strip_prefix('\u{feff}') {
                    Some(rest) => ("\u{feff}", rest),
                    None => ("", old.as_str()),
                };
                match crate::manifest_text::merge(old, &fresh).map_err(kept)? {
                    Some(text) => format!("{bom}{text}"),
                    None => return Ok(()),
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => fresh,
            Err(e) => return Err(kept(e.to_string())),
        };
        if fs::read(&path).ok().as_deref() != Some(text.as_bytes()) {
            write_atomic(&path, text.as_bytes())?;
        }
        Ok(())
    }

    pub fn display_name(&self, project: &Path) -> String {
        self.map
            .as_ref()
            .map(|m| m.name.clone())
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| {
                project
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_default()
            })
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct FileEntry {
    pub archive_name: String,
    pub project_path: String,
    pub size: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub codec: Option<String>,
    /// Why a matching codec was not used.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// What the codec noticed while decoding (e.g. which layout variant was chosen).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub info: Vec<String>,
}

#[derive(Debug, Default, Serialize)]
pub struct UnpackReport {
    pub files: Vec<FileEntry>,
    /// Files whose name could not be recovered. Saved under `unnamed/` but
    /// not packed.
    pub unnamed: Vec<String>,
    /// Files that could not be read at all.
    pub errors: Vec<(String, String)>,
    pub written: usize,
    pub deleted: usize,
    pub unchanged: usize,
    /// Files with a `\` in their name (left by an older version on Linux) that a sync would have
    /// deleted and left alone instead, from the project root with `/` between folders (the app offers
    /// to move them where they belong). A folder kept for one ends in `/`.
    pub strays: Vec<String>,
    /// Classic files the sync kept as the project had them (`keep_classic_over_hd`), from the project root with `/`
    /// between folders: the map held the bytes of their `_HD.w3mod/` version under the plain name.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub kept_classic: Vec<String>,
    /// `.mdl` files the sync left as the project had them (`keep_mdl_header_only`), from the project root
    /// with `/` between folders: only the `// MDLFile version` / `// Exported on` header lines differed.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub kept_mdl: Vec<String>,
}

impl UnpackReport {
    pub fn is_complete(&self) -> bool {
        self.unnamed.is_empty() && self.errors.is_empty()
    }
}
