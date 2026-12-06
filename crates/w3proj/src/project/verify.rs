//! `verify`: unpack and pack a map in memory and compare.

use super::*;

#[derive(Debug, Serialize)]
pub struct VerifyReport {
    pub files: usize,
    pub codec_files: usize,
    pub codec_fallbacks: Vec<(String, String)>,
    /// Every file a codec claims (chapter maps' files as `<chapter folder>/<name>`): the codec
    /// that read it, or `raw` when it fell back.
    pub codec_use: Vec<(String, String)>,
    pub mismatches: Vec<String>,
    pub unnamed: usize,
    pub errors: Vec<(String, String)>,
    /// `TRIGSTR_<n>` references whose string isn't in the map's war3map.wts (a campaign's own
    /// files: war3campaign.wts), as `TRIGSTR_<n>`; chapter maps' as `<chapter folder>/TRIGSTR_<n>`.
    pub unresolved_strings: Vec<String>,
    /// Maps (`""`: the map itself, else the chapter folder) whose references couldn't be told, and why.
    pub strings_unchecked: Vec<(String, String)>,
}

impl VerifyReport {
    pub fn ok(&self) -> bool {
        self.mismatches.is_empty()
    }
}

/// Files of `ex` that differ between the original and the repacked archive. Chapter maps are
/// compared file by file (they are packed anew, so their archive bytes differ).
pub(super) fn compare(original: &Archive, packed: &Archive, ex: &Extracted, at: &str, out: &mut Vec<String>) {
    if prefix_of(ex).ok().as_deref() != Some(packed.prefix()) {
        out.push(format!("{at}<map header>"));
    }
    for f in &ex.report.files {
        let a = original.read(&f.archive_name).ok();
        let b = packed.read(&f.archive_name).ok();
        let inner = ex.nested.iter().find(|(dir, _)| paths::to_archive_name(dir) == f.archive_name);
        match (inner, a, b) {
            (Some((_, inner)), Some(a), Some(b)) => match (Archive::from_bytes(a), Archive::from_bytes(b)) {
                (Ok(a), Ok(b)) => compare(&a, &b, inner, &format!("{at}{}/", f.archive_name), out),
                _ => out.push(format!("{at}{}", f.archive_name)),
            },
            (None, Some(a), b) if Some(&a) == b.as_ref() => {}
            _ => out.push(format!("{at}{}", f.archive_name)),
        }
    }
}

/// Unpacks and repacks a map in memory and checks every file survives.
/// Codec per file that some codec claims, chapter maps included (see `VerifyReport::codec_use`).
pub(super) fn codec_use(ex: &Extracted, codecs: &Registry) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = ex
        .report
        .files
        .iter()
        .filter(|f| f.codec.is_some() || codecs.for_archive_name(&f.archive_name).next().is_some())
        .map(|f| (f.archive_name.clone(), f.codec.clone().unwrap_or_else(|| "raw".into())))
        .collect();
    for (dir, chapter) in &ex.nested {
        out.extend(codec_use(chapter, codecs).into_iter().map(|(name, c)| (format!("{dir}/{name}"), c)));
    }
    out
}

/// Errs when `ex` isn't a map or campaign: its info file (war3map.w3i, war3campaign.w3f) isn't
/// there or can't be read. The archive reader takes what it can from a damaged file (protected
/// maps carry bogus tables), so a truncated map opens as an archive with no files at all.
pub(super) fn check_readable(ex: &Extracted) -> Result<()> {
    const INFO: [&str; 2] = ["war3map.w3i", "war3campaign.w3f"];
    let is_info = |name: &str| INFO.iter().any(|i| name.eq_ignore_ascii_case(i));
    if ex.report.files.iter().any(|f| is_info(&f.archive_name)) {
        return Ok(());
    }
    if let Some((name, why)) = ex.report.errors.iter().find(|(name, _)| is_info(name)) {
        return Err(Error::Format(format!("not a readable map: {name} can't be read ({why})")));
    }
    let (files, unnamed) = (ex.report.files.len(), ex.report.unnamed.len());
    Err(Error::Format(if files + unnamed + ex.report.errors.len() == 0 {
        "not a readable map: the archive lists no files (truncated or damaged)".into()
    } else {
        format!("not a readable map: no war3map.w3i or war3campaign.w3f among its {files} files ({unnamed} unnamed, {} unreadable)", ex.report.errors.len())
    }))
}

/// `TRIGSTR_<n>` references of `ex` (chapter maps too) that its string table lacks, into
/// `unresolved` with `at` before each; maps whose references can't be told into `unchecked`.
pub(super) fn unresolved_strings(ex: &Extracted, codecs: &Registry, at: &str, unresolved: &mut Vec<String>, unchecked: &mut Vec<(String, String)>) {
    match wts::map_string_refs(&ex.files, codecs) {
        Err(why) => unchecked.push((at.trim_end_matches('/').to_string(), why)),
        Ok(refs) => {
            let table = ex
                .files
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case("war3map.wts") || k.eq_ignore_ascii_case("war3campaign.wts"))
                .map(|(_, bytes)| wts::strings(&crate::lossless::decode(bytes)))
                .unwrap_or_default();
            unresolved.extend(refs.iter().filter(|n| !table.contains_key(n)).map(|n| format!("{at}TRIGSTR_{:0>3}", n.to_string())));
        }
    }
    for (dir, chapter) in &ex.nested {
        unresolved_strings(chapter, codecs, &format!("{at}{dir}/"), unresolved, unchecked);
    }
}

/// The map's terrain and placed objects (chapter maps' too) split into the `map/terrain/` layout as a
/// 2×2 grid and read back (`terrain_layout::split`, then `flatten` as `read_project` reads it): the
/// project files have to come back byte for byte, and the map packed from them has to be the one
/// packed from the flat files. The derived files go into the store and back (`derived::take`, as
/// a split moves them), and a Pathing tool file with overrides over the seams
/// (`terrain_pathing::sample_json`) into the subterrains' `pathing.txt` and back, byte for byte. Between the
/// split and the merge the subterrains are joined, renamed and resized (`terrain_layout::relayout`), which must
/// change nothing either. A terrain kept raw has nothing to split. A map whose placed objects share creation numbers is
/// split as it is (`terrain.json` keeps those numbers, `terrain_objects::Heads::twice`) and must come back the same.
pub(super) fn split_terrain_round_trip(ex: &Extracted, codecs: &Registry, at: &str, out: &mut Vec<String>) {
    use crate::terrain_layout as tl;
    let text = ex.files.keys().find(|k| k.eq_ignore_ascii_case(tl::FLAT_FILE));
    if let Some(text) = text.filter(|k| !ex.manifest.pack.raw.contains(k)) {
        let result = w3e::terrain_from_text(&ex.files[text]).and_then(|t| {
            let base = ex.files.clone();
            let mut files = base.clone();
            tl::split(&mut files, &tl::grid_2x2(t.width, t.height))?;
            let store = crate::derived::take(&mut files);
            if let Some(json) = crate::terrain_pathing::sample_json([t.width, t.height]) {
                let layout = tl::Layout::parse(&files[tl::LAYOUT_FILE])?;
                let sliced = crate::terrain_pathing::slice(&json, &layout)?;
                if crate::terrain_pathing::assemble(&layout, &|p| sliced.get(p).cloned())?.as_deref() != Some(&json[..]) {
                    return Ok(Some("pathing.json"));
                }
                files.extend(sliced);
            }
            // Then the subterrains changed as the Subterrains commands change them (`terrain_layout::relayout`): the south
            // two joined, the north-west renamed and grown one corner east, the north-east shrunk to make room.
            if let [sw, _, nw, _] = &tl::grid_2x2(t.width, t.height)[..] {
                let grow = usize::from(nw.w + 1 < t.width);
                let plan: Vec<tl::Planned> = [
                    format!("south=sw+se:0,0,{},{}", t.width, sw.h),
                    format!("west=nw:0,{},{},{}", nw.y, nw.w + grow, nw.h),
                    format!("ne:{},{},{},{}", nw.w + grow, nw.y, t.width - nw.w - grow, nw.h),
                ]
                .iter()
                .map(|s| s.parse().map_err(Error::Project))
                .collect::<Result<_>>()?;
                tl::relayout(&mut files, &plan)?;
            }
            // And Map Size: grown by two tiles on every side and cut back, the same files (`terrain_layout::write_flat`).
            if !tl::map_size_round_trip(&files, 2)? {
                return Ok(Some("split layout after Map Size grew and shrank it"));
            }
            tl::flatten(&mut files)?;
            files.extend(store);
            if files != base {
                return Ok(Some("project files"));
            }
            let packed = |files: &BTreeMap<String, Vec<u8>>| -> Result<Vec<u8>> {
                let mut encoded = encode_files(files, &ex.manifest.pack.raw, codecs)?;
                for (dir, inner) in &ex.nested {
                    encoded.insert(paths::to_archive_name(dir), pack_extracted(inner, codecs)?);
                }
                build_archive(&ex.manifest, &prefix_of(ex)?, encoded)
            };
            Ok((packed(&files)? != packed(&base)?).then_some("packed map"))
        });
        match result {
            Ok(None) => {}
            Ok(Some(what)) => out.push(format!("{at}war3map.w3e and placed objects (split into map/terrain/ and merged: another {what})")),
            Err(e) => out.push(format!("{at}war3map.w3e and placed objects (split into map/terrain/: {e})")),
        }
    }
    for (dir, chapter) in &ex.nested {
        split_terrain_round_trip(chapter, codecs, &format!("{at}{dir}/"), out);
    }
}

/// Check Trigger Tree on a map's unpacked trigger folders (and its chapters'): an import is never reported, its
/// categories' shared ids neither; anything found is a mismatch.
pub(super) fn trigger_tree_clean(ex: &Extracted, codecs: &Registry, at: &str, out: &mut Vec<String>) {
    use crate::trigger_layout as tl;
    if tl::is_layout(&ex.files, &ex.manifest.pack.raw) {
        for issue in crate::trigger_check::check(&ex.files, Some(tl::language(&ex.files, codecs))) {
            out.push(format!("{at}map/triggers/ (Check Trigger Tree reports an import): {issue}"));
        }
    }
    for (dir, chapter) in &ex.nested {
        trigger_tree_clean(chapter, codecs, &format!("{at}{dir}/"), out);
    }
}

pub fn verify(map: &Path, codecs: &Registry, more_names: Option<&NameSource>) -> Result<VerifyReport> {
    let archive = Archive::open(map)?;
    let ex = extract_named(&archive, codecs, more_names);
    check_readable(&ex)?;
    let (mut unresolved, mut strings_unchecked) = (Vec::new(), Vec::new());
    unresolved_strings(&ex, codecs, "", &mut unresolved, &mut strings_unchecked);
    let packed = Archive::from_bytes(pack_extracted(&ex, codecs)?)?;
    let mut mismatches = Vec::new();
    compare(&archive, &packed, &ex, "", &mut mismatches);
    trigger_tree_clean(&ex, codecs, "", &mut mismatches);
    split_terrain_round_trip(&ex, codecs, "", &mut mismatches);
    Ok(VerifyReport {
        files: ex.report.files.len(),
        codec_files: ex.report.files.iter().filter(|f| f.codec.is_some()).count(),
        codec_fallbacks: ex
            .report
            .files
            .iter()
            .filter_map(|f| Some((f.archive_name.clone(), f.note.clone()?)))
            .collect(),
        codec_use: codec_use(&ex, codecs),
        mismatches,
        unnamed: ex.report.unnamed.len(),
        errors: ex.report.errors,
        unresolved_strings: unresolved,
        strings_unchecked,
    })
}
