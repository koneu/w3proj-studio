//! Writing a project to disk: syncs, strays, git files, chapter folders, `unpack` and `create`.

use super::*;

/// Replaces `path` with `bytes` in one step (`crate::atomic::write_lazily`: a file replaced is flushed
/// to disk first, a new one isn't) unless it holds them already. A file of another size isn't read to tell.
pub(crate) fn write_if_changed(path: &Path, bytes: &[u8]) -> Result<bool> {
    let same_size = fs::metadata(path).is_ok_and(|m| m.is_file() && m.len() == bytes.len() as u64);
    if same_size && fs::read(path).ok().as_deref() == Some(bytes) {
        return Ok(false);
    }
    crate::atomic::write_lazily(path, bytes)?;
    Ok(true)
}

/// Replaces `path` in one step (`crate::atomic`): a crash mid-write leaves the old file whole, never a
/// truncated one.
pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    Ok(crate::atomic::write(path, bytes)?)
}

/// Refuses a project holding a symbolic link (a junction on Windows) that leads outside the project or nowhere: a pack
/// would read what it points at into the map, and an unpack or sync would write through it (`crate::atomic` writes
/// through links, and a link to nothing yet makes its target). A project cloned from elsewhere can hold such links.
/// Links that stay inside the project are left alone; `.git` isn't looked into. A project that isn't there yet holds
/// nothing.
pub(crate) fn refuse_outside_links(project: &Path) -> Result<()> {
    let root = match fs::canonicalize(project) {
        Ok(r) => r,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(Error::Project(format!("{} can't be checked: {e}", project.display()))),
    };
    let mut stack = vec![project.to_path_buf()];
    let unchecked = |at: &Path, e: std::io::Error| Error::Project(format!("{} can't be checked for links out of the project: {e}", at.display()));
    while let Some(dir) = stack.pop() {
        for entry in fs::read_dir(&dir).map_err(|e| unchecked(&dir, e))? {
            let entry = entry.map_err(|e| unchecked(&dir, e))?;
            let path = entry.path();
            let kind = entry.file_type().map_err(|e| unchecked(&path, e))?;
            if kind.is_symlink() {
                if !fs::canonicalize(&path).is_ok_and(|real| real.starts_with(&root)) {
                    let shown = path.strip_prefix(project).unwrap_or(&path).display().to_string();
                    return Err(Error::Project(format!("{shown} is a symbolic link that leads outside the project (or nowhere): nothing was read or written through it; replace it with the file itself")));
                }
            } else if kind.is_dir() && !(dir == project && entry.file_name() == ".git") {
                stack.push(path);
            }
        }
    }
    Ok(())
}

pub(crate) fn walk(root: &Path) -> Result<Vec<String>> {
    let mut out = Vec::new();
    if !there(root)? {
        return Ok(out);
    }
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for entry in fs::read_dir(&dir)? {
            let entry = entry?;
            let path = entry.path();
            if entry.file_type()?.is_dir() {
                stack.push(path);
            } else if crate::atomic::is_temp(&entry.file_name().to_string_lossy()) {
                // A write in progress (or a crash's leftover): neither packed nor deleted by a sync.
                continue;
            } else {
                let rel = path.strip_prefix(root).unwrap();
                let rel: Vec<String> = rel
                    .components()
                    .map(|c| c.as_os_str().to_string_lossy().into_owned())
                    .collect();
                out.push(rel.join("/"));
            }
        }
    }
    out.sort();
    Ok(out)
}

pub(super) fn remove_empty_dirs(dir: &Path) {
    if let Ok(entries) = fs::read_dir(dir) {
        for e in entries.flatten() {
            if e.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                remove_empty_dirs(&e.path());
                let _ = fs::remove_dir(e.path());
            }
        }
    }
}

/// A file (or folder) with a `\` in its name: on Linux, left by an older version that joined paths
/// with a hand-written `\` (on Windows a name can't hold one). Never deleted by a sync: the app
/// offers to move it where it belongs (`app/src-tauri/src/strays.rs`).
pub(super) fn is_stray(rel: &str) -> bool {
    rel.contains('\\')
}

/// The files in `dir` that aren't in `files` (paths relative to `dir`, `/` between folders): the
/// ones a sync deletes, and the strays it leaves alone.
pub(super) fn extra_files(dir: &Path, files: &BTreeMap<String, Vec<u8>>) -> Result<(Vec<String>, Vec<String>)> {
    let on_disk = walk(dir)?;
    let listed: BTreeSet<&str> = on_disk.iter().map(String::as_str).collect();
    let mut wanted: BTreeMap<String, Vec<&str>> = BTreeMap::new();
    for k in files.keys() {
        wanted.entry(k.to_ascii_lowercase()).or_default().push(k);
    }
    // A file is kept when it has a wanted name exactly, or when it is the file a wanted name in
    // another case opens: on a file system that ignores case (Windows, macOS) the wanted name is
    // there without being listed itself. On one that doesn't (Linux), the wanted name opens nothing
    // yet, or a file of its own that the walk listed: then the existing one goes.
    let kept = |existing: &str| match wanted.get(&existing.to_ascii_lowercase()) {
        None => false,
        Some(names) => names
            .iter()
            .any(|w| *w == existing || (!listed.contains(w) && dir.join(w).is_file())),
    };
    let (strays, gone) = on_disk
        .iter()
        .filter(|existing| !kept(existing))
        .cloned()
        .partition(|existing| is_stray(existing));
    Ok((gone, strays))
}

/// The archive file a project path packs into, lowercased (as `encode_files` names it). `triggers`: the files hold
/// the trigger layout, whose files pack into war3map.wtg (and .wct).
pub(super) fn archive_key(path: &str, raw: &[String], codecs: &Registry, triggers: bool) -> String {
    if triggers && crate::trigger_layout::is_layout_path(path) && !raw.iter().any(|r| r == path) {
        return crate::trigger_layout::WTG.to_string();
    }
    // The object layout's files and the packed object files they make (either half, raw or flat) compare by their
    // kind (`object_layout::object_key`): a kind kept in another form isn't lost.
    if let Some(key) = crate::object_layout::layout_key(path).filter(|_| !raw.iter().any(|r| r == path)) {
        return key;
    }
    let name = match codecs.for_project_path(path) {
        Some((stem, _)) if !raw.iter().any(|r| r == path) => paths::to_archive_name(&stem),
        _ => paths::to_archive_name(path),
    };
    let name = name.to_ascii_lowercase();
    crate::object_layout::object_key(&name).unwrap_or(name)
}

/// What syncing `ex` into `project` would delete under `map/` and `maps/`: the files the user may
/// have added there whose archive file the map doesn't have, from the project root with `/`. A file
/// only written in another form (e.g. `war3map.wtg` raw instead of `map/triggers/`) isn't lost
/// and isn't in it. A chapter map's whole project folder ends in `/`. Strays aren't in it: they are
/// never deleted.
pub fn would_delete(project: &Path, ex: &Extracted, codecs: &Registry) -> Result<Vec<String>> {
    let mut out = Vec::new();
    let incoming = crate::trigger_layout::is_layout(&ex.files, &ex.manifest.pack.raw);
    let kept: BTreeSet<String> = ex.files.keys().map(|p| archive_key(p, &ex.manifest.pack.raw, codecs, incoming)).collect();
    // Raw files as the project on disk has them; a manifest that can't be read stops the sync anyway.
    let old_raw = Manifest::load(project).map(|m| m.pack.raw).unwrap_or_default();
    let on_disk = there(&project.join(MAP_DIR).join(crate::trigger_layout::ROOT_FILE))? && !old_raw.iter().any(|r| r == crate::trigger_layout::ROOT_FILE);
    // The files as the sync writes them (a split terrain layout kept: `terrain_layout::prepare_sync`). Only their names
    // are compared: a file's bytes are copied only when the terrain layout reads them (`sync_reads`), not the assets.
    let names_only = || -> BTreeMap<String, Vec<u8>> {
        ex.files
            .iter()
            .map(|(k, v)| (k.clone(), if crate::terrain_layout::sync_reads(k) { v.clone() } else { Vec::new() }))
            .collect()
    };
    let mut files = names_only();
    // A split project's derived files go into the store, not map/. A map that doesn't fit the project's subterrains (a
    // canvas of another size) can't be synced into it (the write says why), but it can replace it (`replaces`: Replace
    // Map unpacks it into a new folder, one subterrain main over its canvas): its files are then compared as that cut.
    if crate::terrain_layout::prepare_sync(&project.join(MAP_DIR), &mut files).is_err() {
        files = names_only();
        if crate::terrain_layout::split(&mut files, &[]).is_ok() {
            let _derived = crate::derived::take(&mut files);
        }
    }
    let (gone, _) = extra_files(&project.join(MAP_DIR), &files)?;
    out.extend(
        gone.into_iter()
            .filter(|p| !kept.contains(&archive_key(p, &old_raw, codecs, on_disk)))
            .map(|p| format!("{MAP_DIR}/{p}")),
    );
    let maps_dir = project.join(MAPS_DIR);
    // As write_project decides (the folders as its renames leave them); a folder renamed to the new
    // case keeps what it holds.
    let mut folders = subfolders(&maps_dir)?;
    for old in nested_projects(&maps_dir)? {
        let target = chapter_for(&maps_dir, &folders, &old, ex.nested.keys());
        if let ChapterFolder::Rename(new) = &target {
            folders.remove(&old);
            folders.insert(new.clone());
        }
        match target {
            ChapterFolder::Same(k) | ChapterFolder::Rename(k) => out.extend(
                would_delete(&paths::join_rel(&maps_dir, &old), &ex.nested[&k], codecs)?
                    .into_iter()
                    .map(|p| format!("{MAPS_DIR}/{old}/{p}")),
            ),
            ChapterFolder::Gone if !holds_strays(&paths::join_rel(&maps_dir, &old))? => out.push(format!("{MAPS_DIR}/{old}/")),
            ChapterFolder::Gone => {}
        }
    }
    Ok(out)
}

/// Whether a folder holds a stray anywhere below it.
pub(super) fn holds_strays(dir: &Path) -> Result<bool> {
    Ok(walk(dir)?.iter().any(|p| is_stray(p)))
}

/// Whether the path `a` lies inside the folder `b` (both relative, `/` between folders), case ignored: on a file system
/// that ignores case it does.
fn inside(a: &str, b: &str) -> bool {
    a.len() > b.len() && a.as_bytes()[b.len()] == b'/' && a.as_bytes()[..b.len()].eq_ignore_ascii_case(b.as_bytes())
}

/// Replaces the contents of `dir` with `files`, writing only what changed. Strays are left alone and
/// reported, prefixed with `shown` (`dir` from the project root).
///
/// What goes is found first, the files are written, and only then is it deleted: a write failing partway leaves the
/// old files beside the new ones (the next sync finishes it), never a project that lost files and didn't get the new
/// ones. Only a file in the way of a write goes first: one where a written file needs a folder, or one inside a folder
/// whose name a written file takes.
pub(super) fn sync_dir(dir: &Path, shown: &str, files: &BTreeMap<String, Vec<u8>>, report: &mut UnpackReport) -> Result<()> {
    let (gone, strays) = extra_files(dir, files)?;
    report.strays.extend(strays.into_iter().map(|p| format!("{shown}/{p}")));
    let in_the_way = |existing: &str| files.keys().any(|rel| inside(rel, existing) || inside(existing, rel));
    let (first, last): (Vec<String>, Vec<String>) = gone.into_iter().partition(|p| in_the_way(p));
    if !first.is_empty() {
        for existing in &first {
            fs::remove_file(dir.join(existing))?;
            report.deleted += 1;
        }
        remove_empty_dirs(dir);
    }
    for (rel, bytes) in files {
        if write_if_changed(&dir.join(rel), bytes)? {
            report.written += 1;
        } else {
            report.unchanged += 1;
        }
    }
    for existing in last {
        fs::remove_file(dir.join(&existing))?;
        report.deleted += 1;
    }
    remove_empty_dirs(dir);
    Ok(())
}

pub(super) const GITATTRIBUTES: &str = "\
# Keep every map file byte-exact; text files still diff normally.
* -text
*.j diff
*.vjass diff
*.lua diff
*.json diff
*.txt diff
*.wts diff
*.fdf diff
*.toc diff
# Trigger texts keep their own line endings, CRLF in one and LF in the next.
map/triggers/** -text
# Imported assets (models, textures, sounds, videos, fonts) go to Git LFS where it is
# installed; without it git stores them as usual.
*.mdx filter=lfs diff=lfs merge=lfs -text
*.blp filter=lfs diff=lfs merge=lfs -text
*.dds filter=lfs diff=lfs merge=lfs -text
*.tga filter=lfs diff=lfs merge=lfs -text
*.tif filter=lfs diff=lfs merge=lfs -text
*.png filter=lfs diff=lfs merge=lfs -text
*.jpg filter=lfs diff=lfs merge=lfs -text
*.wav filter=lfs diff=lfs merge=lfs -text
*.mp3 filter=lfs diff=lfs merge=lfs -text
*.ogg filter=lfs diff=lfs merge=lfs -text
*.flac filter=lfs diff=lfs merge=lfs -text
*.webm filter=lfs diff=lfs merge=lfs -text
*.avi filter=lfs diff=lfs merge=lfs -text
*.bik filter=lfs diff=lfs merge=lfs -text
*.ttf filter=lfs diff=lfs merge=lfs -text
*.otf filter=lfs diff=lfs merge=lfs -text
# The map's own images (minimap, preview) are small and regenerated: plain git.
/map/war3map*.blp !filter !diff !merge
/map/war3map*.tga !filter !diff !merge
# W3Proj Studio's recorded model shadows (binary, large): Git LFS where it is installed.
/.w3proj/derived-meshes.bin filter=lfs diff=lfs merge=lfs -text
";

/// The lines `GITATTRIBUTES` got with the trigger folders (`crate::trigger_layout`).
pub(super) const GITATTRIBUTES_TRIGGERS: [&str; 2] = ["*.vjass diff\n", "# Trigger texts keep their own line endings, CRLF in one and LF in the next.\nmap/triggers/** -text\n"];

/// The lines `GITATTRIBUTES` got with the record's models' file (`.w3proj/derived-meshes.bin`, written by the app:
/// app/src/builtin/terrain-viewer/derivedmeshes.ts `MESHES_GIT_RULE`, which adds the same lines to a project that has
/// another `.gitattributes`).
pub(super) const GITATTRIBUTES_MESHES: &str = "# W3Proj Studio's recorded model shadows (binary, large): Git LFS where it is installed.\n/.w3proj/derived-meshes.bin filter=lfs diff=lfs merge=lfs -text\n";

/// Whether a project's `.gitattributes` is an earlier default (before the LFS rules, before the trigger folders'
/// lines, before the models' file): replaced by the current one on the next sync (a changed file is left alone).
pub(super) fn outdated_gitattributes(old: &[u8]) -> bool {
    let v3 = GITATTRIBUTES.replace(GITATTRIBUTES_MESHES, "");
    let v2 = GITATTRIBUTES_TRIGGERS.iter().fold(v3.clone(), |s, l| s.replace(l, ""));
    old == GITATTRIBUTES_V1.as_bytes() || old == v2.as_bytes() || old == v3.as_bytes()
}

/// The default `.gitattributes` before the LFS rules.
pub(super) const GITATTRIBUTES_V1: &str = "\
# Keep every map file byte-exact; text files still diff normally.
* -text
*.j diff
*.lua diff
*.json diff
*.txt diff
*.wts diff
*.fdf diff
*.toc diff
";

/// `build/`: everything made here and local (`crate::derived::IGNORED`). `.*.tmp`: a file being saved (`crate::atomic`)
/// or one a crash left half written.
pub(super) const GITIGNORE: &str = "build/\n.*.tmp\n";

/// Writes an extracted archive into a project directory. Existing pack
/// settings in the manifest are kept.
pub fn write_files(project: &Path, ex: Extracted) -> Result<UnpackReport> {
    write_project(project, ex, true, false)
}

/// The manifest a sync into `project` keeps the pack settings of; None when there is none. One that is
/// there but can't be read stops the sync: written anew, it would lose the pack settings (output, raw
/// files) the user put in it.
pub(super) fn old_manifest(project: &Path) -> Result<Option<Manifest>> {
    if !there(&project.join(MANIFEST))? {
        return Ok(None);
    }
    let manifest = Manifest::load(project).map_err(|e| {
        Error::Project(format!(
            "{e}. Nothing was written: {} is kept as it is; fix it (or move it away) and sync again",
            project.join(MANIFEST).display()
        ))
    })?;
    // A map unpacked into a files project would turn it into a map project (its kind is not the map's to keep).
    manifest.require_map(project, "sync into")?;
    Ok(Some(manifest))
}

/// The graphics mode folder whose version of a file the World Editor in HD mode saves under the plain name.
pub(super) const HD_FOLDER: &str = "_HD.w3mod/";

/// Classic files a sync keeps as the project has them: a plain file (no mode folder) of `files` whose bytes are those
/// of its `_HD.w3mod/` version in the same map, where the project's own copy (in `map_dir`) differs. The World Editor
/// in HD mode saves so: an import a placed unit uses as its model, held plain (Classic) and below `_HD.w3mod\`, is
/// written back with the HD file's bytes under the plain name (we-drive, HD, branch we-compare-2, 2026-11-18:
/// make-import-modes.mjs import-modes-units, `war3mapImported\both.mdx`; the same map's imports no unit uses are
/// written back unchanged). Synced as it is, the project would lose its Classic model. `files` gets the project's
/// bytes back for those; returns their paths (relative to `map/`). A project copy that isn't there is nothing to
/// keep; one that can't be read stops the sync.
pub(super) fn keep_classic_over_hd(map_dir: &Path, files: &mut BTreeMap<String, Vec<u8>>) -> Result<Vec<String>> {
    let mut kept = Vec::new();
    let twins: Vec<(String, String)> = files
        .keys()
        .filter_map(|k| k.strip_prefix(HD_FOLDER).map(|plain| (plain.to_string(), k.clone())))
        .collect();
    for (plain, hd) in twins {
        let (Some(new), Some(hd_bytes)) = (files.get(&plain), files.get(&hd)) else { continue };
        if new != hd_bytes {
            continue;
        }
        let own = match fs::read(map_dir.join(&plain)) {
            Ok(b) => b,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => {
                return Err(Error::Project(format!(
                    "{} can't be read ({e}): the map holds its _HD.w3mod version's bytes under its name, and without the \
                     project's copy the sync can't tell whether that replaces it. The sync stopped before writing this project",
                    map_dir.join(&plain).display()
                )))
            }
        };
        if own != *new {
            files.insert(plain.clone(), own);
            kept.push(plain);
        }
    }
    Ok(kept)
}

/// Returns the body of a text `.mdl` starting right after a two-line export header
/// (`// MDLFile version…` followed by `// Exported on …`), or `None` when the file doesn't have
/// both lines or has nothing after them.
pub(super) fn strip_mdl_export_header(bytes: &[u8]) -> Option<&[u8]> {
    let n1 = bytes.iter().position(|&b| b == b'\n')?;
    let line1 = bytes[..n1].strip_suffix(b"\r").unwrap_or(&bytes[..n1]);
    if !line1.starts_with(b"// MDLFile version\t") && !line1.starts_with(b"// MDLFile version ") {
        return None;
    }
    let rest = &bytes[n1 + 1..];
    let n2 = rest.iter().position(|&b| b == b'\n')?;
    let line2 = rest[..n2].strip_suffix(b"\r").unwrap_or(&rest[..n2]);
    if !line2.starts_with(b"// Exported on ") {
        return None;
    }
    let body = &rest[n2 + 1..];
    (!body.is_empty()).then_some(body)
}

/// `.mdl` files a sync leaves as the project has them: existing files under `map_dir` where both
/// the project's copy and the incoming one have the two-line export header (`// MDLFile version` /
/// `// Exported on`) and are byte-identical from line 3 onward. Files that aren't on disk yet are
/// untouched (fresh imports unpack verbatim); a file on disk that can't be read stops the sync
/// before anything is written.
pub(super) fn keep_mdl_header_only(map_dir: &Path, files: &mut BTreeMap<String, Vec<u8>>) -> Result<Vec<String>> {
    let mut kept = Vec::new();
    for (rel, new) in files.iter_mut() {
        if !Path::new(rel).extension().is_some_and(|e| e.eq_ignore_ascii_case("mdl")) {
            continue;
        }
        let Some(new_body) = strip_mdl_export_header(new) else { continue };
        let own = match fs::read(map_dir.join(rel)) {
            Ok(b) => b,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => {
                return Err(Error::Project(format!(
                    "{} can't be read ({e}): without the project's copy the sync can't tell whether only its \
                     export header changed. The sync stopped before writing this project",
                    map_dir.join(rel).display()
                )))
            }
        };
        if own == *new {
            continue;
        }
        if strip_mdl_export_header(&own) == Some(new_body) {
            *new = own;
            kept.push(rel.clone());
        }
    }
    Ok(kept)
}

/// `top`: the project itself (gets git files), not a chapter map inside a campaign.
pub(super) fn write_project(project: &Path, mut ex: Extracted, top: bool, overwrite_mdl_headers: bool) -> Result<UnpackReport> {
    // Nothing is written through a link that leads out of the project (its chapter maps are inside it).
    if top {
        refuse_outside_links(project)?;
    }
    // A project from before the local files were in build/ is moved over (its chapter maps too).
    if top && there(&project.join(MANIFEST))? {
        crate::derived::move_local(project)?;
    }
    // Before anything is written: a project copy that can't be read stops the sync here.
    let map_dir = project.join(MAP_DIR);
    let kept = keep_classic_over_hd(&map_dir, &mut ex.files)?;
    let kept_mdl = if overwrite_mdl_headers {
        Vec::new()
    } else {
        keep_mdl_header_only(&map_dir, &mut ex.files)?
    };
    // A project with the split terrain layout keeps it: the map's terrain goes into its subterrains, its derived files
    // into the store (`crate::derived`; ones in map/ from before the store existed go, the map's replace them).
    // A project still in the flat layout (made before the split one became the only one) is converted first, as
    // `w3proj terrain split` does; one that can't be (its terrain kept raw) stays flat.
    if !crate::terrain_layout::is_split_on_disk(&map_dir)? && map_dir.join(crate::terrain_layout::FLAT_FILE).is_file() && there(&project.join(MANIFEST))? {
        let _ = crate::terrain_layout::split_project(project, &[]);
    }
    let derived = crate::terrain_layout::prepare_sync(&map_dir, &mut ex.files)?;
    // A new project's terrain is split too (one subterrain over the whole canvas).
    let split = crate::terrain_layout::is_split_on_disk(&map_dir)? || crate::terrain_layout::is_split(&ex.files)?;
    // The trigger folders keep the names they have on disk; a script Studio generated goes into the store
    // (`crate::trigger_layout::prepare_sync`).
    let script = crate::trigger_layout::prepare_sync(project, &mut ex.files)?;
    // The object folders keep an order.txt that still gives the map's order (`crate::object_layout::prepare_sync`). A
    // project still holding the flat object files (`war3map.w3u.json`, …) loses them below: the map's go into map/objects/.
    crate::object_layout::prepare_sync(&map_dir, &mut ex.files)?;
    fs::create_dir_all(project)?;
    if let Some(old) = old_manifest(project)? {
        let mut raw = old.pack.raw;
        raw.extend(ex.manifest.pack.raw);
        raw.sort();
        raw.dedup();
        ex.manifest.pack = PackSettings {
            output: old.pack.output,
            raw,
            list_locale_tables: old.pack.list_locale_tables,
        };
    }
    // The manifest is saved last (below): a sync failing partway leaves the old one, which still describes the old files
    // it keeps (nothing is deleted before the new files are all written, `sync_dir`).
    let header_path = project.join(HEADER_FILE);
    if let Some(h) = &ex.raw_header {
        write_if_changed(&header_path, h)?;
    }
    for (name, text) in [(".gitattributes", GITATTRIBUTES), (".gitignore", GITIGNORE)] {
        let p = project.join(name);
        if !top {
            continue;
        }
        let outdated = name == ".gitattributes" && fs::read(&p).is_ok_and(|old| outdated_gitattributes(&old));
        if !there(&p)? || outdated {
            write_atomic(&p, text.as_bytes())?;
        }
    }
    let mut report = ex.report;
    report.kept_classic.extend(kept.into_iter().map(|p| format!("{MAP_DIR}/{p}")));
    report.kept_mdl.extend(kept_mdl.into_iter().map(|p| format!("{MAP_DIR}/{p}")));
    sync_dir(&map_dir, MAP_DIR, &ex.files, &mut report)?;
    if split {
        crate::derived::sync_store(project, &derived)?;
        if top {
            crate::derived::ensure_ignored(project)?;
        }
    }
    // The agent file sits next to .gitignore: written when absent, never rewritten (`agent_file`).
    if top {
        crate::agent_file::ensure(project, crate::agent_file::Kind::of(project)?)?;
    }
    // The map's pathing, shadows and minimap came with its terrain and doodads: they follow these (`derived`).
    if split {
        crate::derived::record_synced(project, &derived)?;
    } else {
        crate::derived::record_now_with_base(project)?;
    }
    // A generated script lives in the store, not in git, and follows the map's files as Studio wrote it; a kept one is
    // in map/ (a generated one the project had goes).
    crate::derived::sync_script_store(project, script.as_ref().map(|(n, b)| (n.as_str(), b.as_slice())))?;
    if script.is_some() {
        if top {
            crate::derived::ensure_ignored(project)?;
        }
        crate::derived::record_script_now(project)?;
    } else {
        crate::derived::clear_script_record(project)?;
    }
    // Chapter maps: one project each; ones no longer in the campaign are removed (unless a stray is
    // in one: then it stays as it is).
    let maps_dir = project.join(MAPS_DIR);
    let mut folders = subfolders(&maps_dir)?;
    // Chapters no longer in the campaign go once the others are written.
    let mut gone_chapters = Vec::new();
    for old in nested_projects(&maps_dir)? {
        let keep = match chapter_for(&maps_dir, &folders, &old, ex.nested.keys()) {
            ChapterFolder::Same(_) => true,
            // Its name in another case, on a file system that tells them apart: renamed, so what else the
            // folder holds (its manifest, build/) stays, and the sync below sees what it had.
            ChapterFolder::Rename(new) => {
                let to = paths::join_rel(&maps_dir, &new);
                // A chapter in a folder: the folder in the new case may not be there yet.
                if let Some(parent) = to.parent() {
                    fs::create_dir_all(parent)?;
                }
                fs::rename(paths::join_rel(&maps_dir, &old), to)?;
                folders.remove(&old);
                folders.insert(new);
                true
            }
            ChapterFolder::Gone => false,
        };
        if !keep {
            if holds_strays(&paths::join_rel(&maps_dir, &old))? {
                report.strays.push(format!("{MAPS_DIR}/{old}/"));
            } else {
                gone_chapters.push(old);
            }
        }
    }
    // One in the way of a chapter written (a written chapter's folder inside it) goes first.
    let (first, gone_chapters): (Vec<String>, Vec<String>) = gone_chapters.into_iter().partition(|old| ex.nested.keys().any(|new| inside(new, old)));
    for old in first {
        fs::remove_dir_all(paths::join_rel(&maps_dir, &old))?;
        report.deleted += 1;
    }
    let has_chapters = !ex.nested.is_empty();
    for (dir, inner) in std::mem::take(&mut ex.nested) {
        let r = write_project(&paths::join_rel(&maps_dir, &dir), inner, false, overwrite_mdl_headers)?;
        report.written += r.written;
        report.unchanged += r.unchanged;
        report.deleted += r.deleted;
        report.strays.extend(r.strays.into_iter().map(|p| format!("{MAPS_DIR}/{dir}/{p}")));
        report.kept_classic.extend(r.kept_classic.into_iter().map(|p| format!("{MAPS_DIR}/{dir}/{p}")));
        report.kept_mdl.extend(r.kept_mdl.into_iter().map(|p| format!("{MAPS_DIR}/{dir}/{p}")));
    }
    for old in gone_chapters {
        fs::remove_dir_all(paths::join_rel(&maps_dir, &old))?;
        report.deleted += 1;
    }
    remove_empty_dirs(&maps_dir);
    // The chapters' stores and records are local too (their projects have no `.gitignore`: the campaign's covers them).
    if top && has_chapters {
        crate::derived::ensure_ignored(project)?;
    }
    // What couldn't be named: replaced as a whole (not counted), strays aside.
    let unnamed_dir = project.join(UNNAMED_DIR);
    let mut scratch = UnpackReport::default();
    sync_dir(&unnamed_dir, UNNAMED_DIR, &ex.unnamed, &mut scratch)?;
    if ex.unnamed.is_empty() {
        let _ = fs::remove_dir(&unnamed_dir);
    }
    report.strays.extend(scratch.strays);
    if ex.raw_header.is_none() && there(&header_path)? {
        fs::remove_file(&header_path)?;
    }
    ex.manifest.save(project)?;
    Ok(report)
}

/// More candidate names, produced only when an archive has files left unnamed.
pub type NameSource = std::sync::Arc<dyn Fn() -> Vec<String> + Send + Sync>;

#[derive(Clone, Default)]
pub struct UnpackOptions {
    /// Write the project even if some files could not be read or named.
    pub allow_incomplete: bool,
    /// Tried when names are missing (protected maps and campaigns): e.g. the game's file paths.
    pub more_names: Option<NameSource>,
    /// Write nothing and return `Error::WouldDelete` when the sync would delete files under `map/`
    /// or `maps/` (`would_delete`), so the caller can ask first.
    pub refuse_deletes: bool,
    /// With `refuse_deletes`: the project the written one takes the place of (the Campaign Editor's
    /// Replace Map unpacks into a new folder, then swaps it in). What would be deleted is what that
    /// one has that the map doesn't, from its root.
    pub replaces: Option<PathBuf>,
    /// Write incoming `.mdl` files verbatim even when only their export header lines changed (used when
    /// restoring a checkpoint or overwriting an existing project).
    pub overwrite_mdl_headers: bool,
    /// Record the map file's identity (file name, size, SHA-1, MD5, date) in the manifest's `[[replay.maps]]`
    /// (`map_sources`), so replays of that file count as of the project: the app's Import Map and Sync from Map, and
    /// `w3proj unpack`. Not for a checkpoint or a chapter added to a campaign. A map folder has no file to record.
    pub record_source: bool,
}

/// Extracts, asking `more_names` for candidates if files are left unnamed (`extract_more`).
pub(super) fn extract_named(archive: &Archive, codecs: &Registry, more_names: Option<&NameSource>) -> Extracted {
    extract_more(archive, codecs, more_names)
}

/// Imports a map into a (new or existing) project directory.
/// `map` may be a map folder (`extract_dir`); the project can't be in it or around it.
pub fn unpack(map: &Path, project: &Path, codecs: &Registry, opts: &UnpackOptions) -> Result<UnpackReport> {
    let ex = if map.is_dir() {
        let (a, b) = (absolute(map), absolute(project));
        if a.starts_with(&b) || b.starts_with(&a) {
            return Err(Error::Project(format!(
                "the project folder {} can't be inside the map folder {} or hold it",
                project.display(),
                map.display()
            )));
        }
        extract_dir(map, codecs)?
    } else {
        extract_named(&Archive::open(map)?, codecs, opts.more_names.as_ref())
    };
    if !ex.report.is_complete() && !opts.allow_incomplete {
        return Err(Error::Incomplete(Box::new(ex.report)));
    }
    if opts.refuse_deletes {
        // An unreadable manifest stops the sync anyway (write_project): said first, not after a question
        // about deleting.
        old_manifest(project)?;
        let gone = would_delete(opts.replaces.as_deref().unwrap_or(project), &ex, codecs)?;
        if !gone.is_empty() {
            return Err(Error::WouldDelete(gone));
        }
    }
    let mut report = write_project(project, ex, true, opts.overwrite_mdl_headers)?;
    // After the files: the map digest recorded is the project's map as written. The project is written whether or not
    // this works; what kept it from being recorded is said.
    if opts.record_source && map.is_file() {
        match super::map_sources::of_file(project, map, super::map_sources::FROM_IMPORT).and_then(|s| super::map_sources::add(project, s.clone()).map(|_| s)) {
            Ok(s) => report.source = Some(s),
            Err(e) => report.source_error = Some(e.to_string()),
        }
    }
    Ok(report)
}

/// The path made absolute and canonical where it exists (a project folder may not exist yet: then
/// its nearest existing parent is canonical and the rest is appended).
pub(super) fn absolute(p: &Path) -> PathBuf {
    let p = std::path::absolute(p).unwrap_or_else(|_| p.to_path_buf());
    let mut rest = Vec::new();
    let mut at = p.as_path();
    loop {
        if let Ok(c) = at.canonicalize() {
            return rest.iter().rev().fold(c, |acc: PathBuf, part| acc.join(part));
        }
        match (at.parent(), at.file_name()) {
            (Some(parent), Some(name)) => {
                rest.push(name.to_os_string());
                at = parent;
            }
            _ => return p,
        }
    }
}

/// Starts an empty project for a new map: manifest (with the map header),
/// git files and an empty `map/` folder. With `header` None it is a campaign's
/// (`.w3n` archives have no map header). The files are written by the caller.
/// Fails if the directory exists and isn't empty.
pub fn create(project: &Path, header: Option<MapHeader>) -> Result<()> {
    let campaign = header.is_none();
    create_as(project, header, campaign)
}

/// Makes `project` (an existing folder, whatever it holds) a files project: writes `w3proj.toml` with
/// `[project] kind = "files"` and nothing else. A folder that has a manifest already is refused, whatever it says.
pub fn create_files(project: &Path) -> Result<()> {
    if !is_folder(project)? {
        return Err(Error::Project(format!("{} is not a folder", project.display())));
    }
    if there(&project.join(MANIFEST))? {
        return Err(Error::Project(format!("{} has a {MANIFEST} already", project.display())));
    }
    Manifest::files().save(project)
}

/// `create`, with `campaign` said outright: a map saved by World Editor 3.0.1 has no header either, but is no
/// campaign (the agent file describes the layout of the kind).
pub fn create_as(project: &Path, header: Option<MapHeader>, campaign: bool) -> Result<()> {
    if there(project)? && fs::read_dir(project)?.next().is_some() {
        return Err(Error::Project(format!("{} is not empty", project.display())));
    }
    fs::create_dir_all(project.join(MAP_DIR))?;
    let kind = if campaign { crate::agent_file::Kind::Campaign } else { crate::agent_file::Kind::Split };
    let manifest = Manifest {
        format: FORMAT_VERSION,
        map: header,
        archive: ArchiveSettings::default(),
        pack: PackSettings::default(),
        project: ProjectSettings::default(),
    };
    manifest.save(project)?;
    for (name, text) in [(".gitattributes", GITATTRIBUTES), (".gitignore", GITIGNORE)] {
        write_atomic(&project.join(name), text.as_bytes())?;
    }
    crate::agent_file::ensure(project, kind)?;
    Ok(())
}

/// Packs a project into a `.w3x`. Writes atomically via a temp file.
/// Folders under `maps/` that are projects (chapter maps of a campaign), at any depth (a chapter the archive holds in a
/// folder, `Chapters\One.w3x`, is `Chapters/One.w3x`); a project's own folders aren't looked into.
pub(super) fn nested_projects(maps_dir: &Path) -> Result<Vec<String>> {
    let mut out = Vec::new();
    for (rel, project) in folders_below(maps_dir)? {
        if project {
            out.push(rel);
        }
    }
    out.sort();
    Ok(out)
}

/// The folders under `dir` as `/`-separated paths from it (none when it isn't there), whether each is a project; a
/// project's own folders aren't looked into.
pub(super) fn folders_below(dir: &Path) -> Result<Vec<(String, bool)>> {
    let mut out = Vec::new();
    if !is_folder(dir)? {
        return Ok(out);
    }
    let mut stack = vec![(dir.to_path_buf(), String::new())];
    while let Some((at, prefix)) = stack.pop() {
        for entry in fs::read_dir(&at)? {
            let entry = entry?;
            if !entry.file_type()?.is_dir() {
                continue;
            }
            let rel = format!("{prefix}{}", entry.file_name().to_string_lossy());
            let project = there(&entry.path().join(MANIFEST))?;
            if !project {
                stack.push((entry.path(), format!("{rel}/")));
            }
            out.push((rel, project));
        }
    }
    Ok(out)
}

/// The folders under `dir` (`folders_below`; none when it isn't there).
pub(super) fn subfolders(dir: &Path) -> Result<BTreeSet<String>> {
    Ok(folders_below(dir)?.into_iter().map(|(rel, _)| rel).collect())
}

/// What a sync does with an existing chapter folder (see `chapter_for`).
#[derive(Debug, PartialEq)]
pub(super) enum ChapterFolder {
    /// It is the folder of this chapter the sync brings: synced in place.
    Same(String),
    /// A chapter the sync brings has its name in another case, on a file system that tells cases
    /// apart, and no folder of its own yet: the folder is renamed to it.
    Rename(String),
    /// No chapter the sync brings is in it: it goes.
    Gone,
}

/// What becomes of the chapter folder `existing` under `maps_dir` on a sync bringing the chapters
/// `wanted`; `folders`: every folder there. Like `extra_files` for files: a wanted name is it
/// exactly, or opens it in another case (a file system that ignores case: the wanted name isn't among
/// `folders` itself, yet opens a folder). On one that doesn't, a wanted name in another case with no
/// folder of its own gets this one; one that has its own folder leaves this one to go.
pub(super) fn chapter_for<'a>(
    maps_dir: &Path,
    folders: &BTreeSet<String>,
    existing: &str,
    wanted: impl Iterator<Item = &'a String>,
) -> ChapterFolder {
    let others: Vec<&String> = wanted.filter(|w| w.eq_ignore_ascii_case(existing)).collect();
    if let Some(w) = others.iter().find(|w| **w == existing) {
        return ChapterFolder::Same((*w).clone());
    }
    for w in others {
        if folders.contains(w.as_str()) {
            continue;
        }
        return if paths::join_rel(maps_dir, w).is_dir() { ChapterFolder::Same(w.clone()) } else { ChapterFolder::Rename(w.clone()) };
    }
    ChapterFolder::Gone
}
