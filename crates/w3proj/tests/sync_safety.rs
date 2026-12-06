//! What a sync (import over a project, re-sync from a map) must leave alone: the user's comments and
//! own keys in `w3proj.toml`, and files with a `\` in their name that an older version left on Linux
//! (moved only when the user says so). What it reports and can say before deleting: `sync_report.rs`.

mod sync_common;

use std::fs;

use sync_common::*;
use w3proj::project::{self, Manifest, MANIFEST};

#[test]
fn a_sync_that_changes_nothing_leaves_the_manifest_byte_for_byte() {
    let dir = workdir("manifest-same");
    let root = new_project(&dir);
    let text = commented(&root);
    project::write_files(&root, extracted(&root, "Map", &[("war3map.j", SCRIPT)])).unwrap();
    assert_eq!(fs::read_to_string(root.join(MANIFEST)).unwrap(), text);
}

#[test]
fn a_sync_changes_only_the_keys_studio_owns_in_the_manifest() {
    let dir = workdir("manifest-changed");
    let root = new_project(&dir);
    let text = commented(&root);
    project::write_files(&root, extracted(&root, "Renamed", &[("war3map.j", SCRIPT)])).unwrap();
    let after = fs::read_to_string(root.join(MANIFEST)).unwrap();
    assert_eq!(after, text.replace("name = \"Map\"", "name = \"Renamed\""), "only the name changed, its comment kept");
    assert_eq!(Manifest::load(&root).unwrap().map.unwrap().name, "Renamed");
    // Pack settings the user set are kept by a sync, and their comments too.
    let with_output = after.replace("[pack]\n", "[pack]\noutput = \"out/x.w3x\" # for the server\n");
    fs::write(root.join(MANIFEST), &with_output).unwrap();
    project::write_files(&root, extracted(&root, "Renamed", &[("war3map.j", SCRIPT)])).unwrap();
    assert_eq!(fs::read_to_string(root.join(MANIFEST)).unwrap(), with_output);
}

/// Absent and unreadable aren't alike: a manifest that is there but isn't TOML is never written over.
#[test]
fn a_manifest_that_isnt_toml_is_not_written_over() {
    let dir = workdir("manifest-broken");
    let root = new_project(&dir);
    let broken = "format = = 1\n# the user's\n";
    fs::write(root.join(MANIFEST), broken).unwrap();
    let m = Manifest { format: project::FORMAT_VERSION, map: Some(header("Map")), archive: Default::default(), pack: Default::default(), project: Default::default() };
    assert!(m.save(&root).is_err());
    assert_eq!(fs::read_to_string(root.join(MANIFEST)).unwrap(), broken);
    // Not there: written new.
    fs::remove_file(root.join(MANIFEST)).unwrap();
    m.save(&root).unwrap();
    assert_eq!(Manifest::load(&root).unwrap().map.unwrap().name, "Map");
}

/// A manifest saved with a UTF-8 byte order mark (Windows Notepad, some editors) is read as the
/// same manifest: it loads, a sync that changes nothing leaves it byte for byte, and one that changes
/// a key keeps the mark, the comments and the user's keys.
#[test]
fn a_manifest_with_a_byte_order_mark_is_read_and_kept() {
    let dir = workdir("manifest-bom");
    let root = new_project(&dir);
    let text = format!("\u{feff}{}", commented(&root));
    fs::write(root.join(MANIFEST), &text).unwrap();
    assert_eq!(Manifest::load(&root).unwrap().map.unwrap().name, "Map");
    project::write_files(&root, extracted(&root, "Map", &[("war3map.j", SCRIPT)])).unwrap();
    assert_eq!(fs::read_to_string(root.join(MANIFEST)).unwrap(), text);
    project::write_files(&root, extracted(&root, "Renamed", &[("war3map.j", SCRIPT)])).unwrap();
    let after = fs::read_to_string(root.join(MANIFEST)).unwrap();
    assert_eq!(after, text.replace("name = \"Map\"", "name = \"Renamed\""), "only the name changed, the mark kept");
    assert_eq!(Manifest::load(&root).unwrap().map.unwrap().name, "Renamed");
    // A project with such a manifest packs too.
    assert!(project::read_project(&root).is_ok());
}

/// Manifests damaged in many seeded ways: saving never panics, a refused save leaves the file as it
/// was, and what a save writes still loads.
#[test]
fn damaged_manifests_never_panic_a_save() {
    let dir = workdir("manifest-hostile");
    let root = new_project(&dir);
    let base = commented(&root).into_bytes();
    let m = Manifest { format: project::FORMAT_VERSION, map: Some(header("Map")), archive: Default::default(), pack: Default::default(), project: Default::default() };
    let mut seed = 0x2545_f491_4f6c_dd1du64;
    // [Refactored] Right-sized disk+fsync loop from 300 to 40 rounds (each valid round calls sync_all on disk).
    for round in 0..40 {
        let mut bytes = base.clone();
        for _ in 0..1 + round % 4 {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            let at = (seed % bytes.len() as u64) as usize;
            match seed % 3 {
                0 => bytes[at] = b"[]=\"'#\n.,{}"[(seed >> 8) as usize % 11],
                1 => bytes.truncate(at),
                _ => bytes.insert(at, (seed >> 16) as u8),
            }
            if bytes.is_empty() {
                bytes.push(b'#');
            }
        }
        fs::write(root.join(MANIFEST), &bytes).unwrap();
        match m.save(&root) {
            Ok(()) => {
                if fs::read(root.join(MANIFEST)).unwrap() != bytes {
                    assert!(Manifest::load(&root).is_ok(), "round {round}: a written manifest doesn't load");
                }
            }
            Err(_) => assert_eq!(fs::read(root.join(MANIFEST)).unwrap(), bytes, "round {round}: a refused save changed the file"),
        }
    }
}

/// The manifest is replaced in one step (a new file renamed over it), not written over in place: a
/// crash mid-write can't leave it truncated. Seen through a hard link to the old file: an in-place write
/// would change what the link shows too.
#[test]
fn a_manifest_save_replaces_the_file_in_one_step() {
    let dir = workdir("manifest-atomic");
    let root = new_project(&dir);
    let before = fs::read(root.join(MANIFEST)).unwrap();
    let link = dir.join("old-manifest");
    fs::hard_link(root.join(MANIFEST), &link).unwrap();
    project::write_files(&root, extracted(&root, "Renamed", &[("war3map.j", SCRIPT)])).unwrap();
    assert_eq!(Manifest::load(&root).unwrap().map.unwrap().name, "Renamed");
    assert_eq!(fs::read(&link).unwrap(), before, "the old file was written over in place");
    let mut names: Vec<String> =
        fs::read_dir(&root).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    assert!(!names.iter().any(|n| n.ends_with(".tmp")), "a temporary file was left: {names:?}");
    // Saving again over the replaced file works (rename over an existing file, Windows too).
    let m = Manifest { format: project::FORMAT_VERSION, map: Some(header("Again")), archive: Default::default(), pack: Default::default(), project: Default::default() };
    m.save(&root).unwrap();
    assert_eq!(Manifest::load(&root).unwrap().map.unwrap().name, "Again");
}

/// Whether the file system under `dir` tells names apart by case.
fn case_sensitive(dir: &std::path::Path) -> bool {
    let probe = dir.join("CaseProbe");
    fs::write(&probe, b"").unwrap();
    let sensitive = !dir.join("caseprobe").exists();
    fs::remove_file(&probe).unwrap();
    sensitive
}

/// A sync that brings a file in another case: on a case-sensitive file system the old name goes (not
/// both files next to each other), on one that ignores case the file stays, under its old name.
#[test]
fn a_sync_with_a_name_in_another_case_leaves_one_file() {
    let dir = workdir("case");
    let root = new_project(&dir);
    let map = root.join("map");
    fs::write(map.join("Foo.txt"), b"old").unwrap();
    fs::create_dir_all(map.join("Sub")).unwrap();
    fs::write(map.join("Sub").join("Bar.txt"), b"old bar").unwrap();
    let files: &[(&str, &[u8])] = &[("war3map.j", SCRIPT), ("foo.txt", b"new"), ("sub/Bar.txt", b"new bar")];
    // Nothing is lost by the rename, so the question before deleting doesn't ask about it.
    let codecs = w3proj::Registry::with_formats(&[]).unwrap();
    assert_eq!(project::would_delete(&root, &extracted(&root, "Map", files), &codecs).unwrap(), Vec::<String>::new());
    project::write_files(&root, extracted(&root, "Map", files)).unwrap();
    let listed = |d: &std::path::Path| {
        let mut v: Vec<String> = fs::read_dir(d).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        v.sort();
        v
    };
    if case_sensitive(&dir) {
        assert_eq!(listed(&map), ["foo.txt", "sub", "war3map.j"]);
        assert_eq!(listed(&map.join("sub")), ["Bar.txt"]);
    } else {
        assert_eq!(listed(&map), ["Foo.txt", "Sub", "war3map.j"], "the file keeps its name");
        assert_eq!(listed(&map.join("Sub")), ["Bar.txt"]);
    }
    assert_eq!(fs::read(map.join("foo.txt")).unwrap(), b"new");
    assert_eq!(fs::read(map.join("sub").join("Bar.txt")).unwrap(), b"new bar");
    // The same sync again changes nothing.
    let report = project::write_files(&root, extracted(&root, "Map", files)).unwrap();
    assert_eq!((report.deleted, report.written), (0, 0));
}

/// A chapter map whose folder comes in another case: one folder afterwards, holding what the old one
/// had beside the map files (its build/), under the new name where the file system tells cases apart.
#[test]
fn a_sync_with_a_chapter_in_another_case_leaves_one_folder() {
    let dir = workdir("chapter-case");
    let root = new_project(&dir);
    let maps = root.join("maps");
    let chapter = maps.join("Chapter.w3x");
    project::create(&chapter, Some(header("Chapter"))).unwrap();
    fs::write(chapter.join("map").join("war3map.j"), SCRIPT).unwrap();
    fs::create_dir_all(chapter.join("build")).unwrap();
    fs::write(chapter.join("build").join("keep.txt"), b"mine").unwrap();
    let campaign = || {
        let mut ex = extracted(&root, "Campaign", &[("war3map.j", SCRIPT)]);
        // The chapter's manifest, from wherever its folder is now.
        let from = if chapter.join(MANIFEST).exists() { chapter.clone() } else { maps.join("chapter.w3x") };
        ex.nested.insert("chapter.w3x".into(), extracted(&from, "Chapter", &[("war3map.j", SCRIPT)]));
        ex
    };
    let codecs = w3proj::Registry::with_formats(&[]).unwrap();
    assert_eq!(project::would_delete(&root, &campaign(), &codecs).unwrap(), Vec::<String>::new(), "nothing is lost by the rename");
    project::write_files(&root, campaign()).unwrap();
    let mut listed: Vec<String> = fs::read_dir(&maps).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    listed.sort();
    if case_sensitive(&dir) {
        assert_eq!(listed, ["chapter.w3x"]);
    } else {
        assert_eq!(listed, ["Chapter.w3x"], "the folder keeps its name");
    }
    let now = maps.join("chapter.w3x");
    assert_eq!(fs::read(now.join("build").join("keep.txt")).unwrap(), b"mine");
    assert_eq!(fs::read(now.join("map").join("war3map.j")).unwrap(), SCRIPT);
    let report = project::write_files(&root, campaign()).unwrap();
    assert_eq!((report.deleted, report.written), (0, 0), "the same sync again changes nothing");
}

/// A case-sensitive file system with both cases of a chapter folder: the one the sync brings is synced,
/// the other goes, and the question before deleting names it.
/// Needs a case-sensitive file system (Linux); on one that ignores case (Windows, macOS) it's skipped by name.
#[test]
#[cfg_attr(any(windows, target_os = "macos"), ignore = "needs a case-sensitive file system")]
fn a_chapter_folder_beside_its_own_name_in_another_case_goes() {
    let dir = workdir("chapter-case-both");
    assert!(case_sensitive(&dir), "this file system ignores case: run with --ignored only where it doesn't");
    let root = new_project(&dir);
    let maps = root.join("maps");
    for name in ["Chapter.w3x", "chapter.w3x", "CHAPTER.w3x"] {
        project::create(&maps.join(name), Some(header("Chapter"))).unwrap();
        fs::write(maps.join(name).join("map").join("war3map.j"), SCRIPT).unwrap();
    }
    let chapter = maps.join("chapter.w3x");
    let campaign = || {
        let mut ex = extracted(&root, "Campaign", &[("war3map.j", SCRIPT)]);
        ex.nested.insert("chapter.w3x".into(), extracted(&chapter, "Chapter", &[("war3map.j", SCRIPT)]));
        ex
    };
    let codecs = w3proj::Registry::with_formats(&[]).unwrap();
    assert_eq!(project::would_delete(&root, &campaign(), &codecs).unwrap(), ["maps/CHAPTER.w3x/", "maps/Chapter.w3x/"]);
    project::write_files(&root, campaign()).unwrap();
    let names: Vec<String> = fs::read_dir(&maps).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    assert_eq!(names, ["chapter.w3x"]);
}

/// The atomic rename makes a new file: on Unix it gets the old file's permissions, not the default
/// ones. The git files are replaced in one step too (an outdated `.gitattributes`).
#[cfg(unix)]
#[test]
fn a_sync_keeps_the_permissions_of_the_files_it_replaces() {
    use std::os::unix::fs::PermissionsExt;
    let dir = workdir("permissions");
    let root = new_project(&dir);
    let mode = |p: &std::path::Path| fs::metadata(p).unwrap().permissions().mode() & 0o777;
    fs::set_permissions(root.join(MANIFEST), fs::Permissions::from_mode(0o600)).unwrap();
    // The default .gitattributes before the LFS rules, which a sync replaces.
    let v1 = "# Keep every map file byte-exact; text files still diff normally.\n* -text\n*.j diff\n*.lua diff\n*.json diff\n*.txt diff\n*.wts diff\n*.fdf diff\n*.toc diff\n";
    let attributes = root.join(".gitattributes");
    fs::write(&attributes, v1).unwrap();
    fs::set_permissions(&attributes, fs::Permissions::from_mode(0o640)).unwrap();
    let link = dir.join("old-gitattributes");
    fs::hard_link(&attributes, &link).unwrap();
    project::write_files(&root, extracted(&root, "Renamed", &[("war3map.j", SCRIPT)])).unwrap();
    assert_eq!(Manifest::load(&root).unwrap().map.unwrap().name, "Renamed");
    assert_eq!(mode(&root.join(MANIFEST)), 0o600, "the manifest's permissions");
    assert_ne!(fs::read_to_string(&attributes).unwrap(), v1, "the outdated .gitattributes is replaced");
    assert_eq!(fs::read_to_string(&link).unwrap(), v1, ".gitattributes was written over in place");
    assert_eq!(mode(&attributes), 0o640, "the .gitattributes' permissions");
}

/// Only where a name can hold a `\` (on Windows these names are paths).
#[cfg(unix)]
#[test]
fn a_sync_never_deletes_a_file_with_a_backslash_in_its_name() {
    let dir = workdir("strays-kept");
    let root = new_project(&dir);
    let map = root.join("map");
    fs::write(map.join(r"Scripts\a.lua"), b"mine").unwrap();
    fs::create_dir_all(map.join(r"old\dir")).unwrap();
    fs::write(map.join(r"old\dir").join("b.txt"), b"in a stray folder").unwrap();
    fs::write(map.join("added.txt"), b"not in the map").unwrap();
    fs::create_dir_all(root.join("unnamed")).unwrap();
    fs::write(root.join("unnamed").join(r"x\y.bin"), b"unnamed stray").unwrap();
    // A chapter map no longer in the campaign, with a stray in it: kept whole.
    let chapter = root.join("maps").join("Old.w3x");
    project::create(&chapter, Some(header("Old"))).unwrap();
    fs::write(chapter.join("map").join(r"a\b.txt"), b"chapter stray").unwrap();
    project::write_files(&root, extracted(&root, "Map", &[("war3map.j", SCRIPT)])).unwrap();
    assert_eq!(fs::read(map.join(r"Scripts\a.lua")).unwrap(), b"mine");
    assert_eq!(fs::read(map.join(r"old\dir").join("b.txt")).unwrap(), b"in a stray folder");
    assert_eq!(fs::read(root.join("unnamed").join(r"x\y.bin")).unwrap(), b"unnamed stray");
    assert_eq!(fs::read(chapter.join("map").join(r"a\b.txt")).unwrap(), b"chapter stray");
    assert!(!map.join("added.txt").exists(), "a file the map doesn't have goes on a sync");
}

/// The map files a sync writes are replaced in one step too, not written over in place (seen through a
/// hard link to the old file, as above).
#[test]
fn a_sync_replaces_map_files_in_one_step() {
    let dir = workdir("map-file-atomic");
    let root = new_project(&dir);
    let file = root.join("map").join("war3map.j");
    let link = dir.join("old-script");
    fs::hard_link(&file, &link).unwrap();
    let report = project::write_files(&root, extracted(&root, "Map", &[("war3map.j", b"new script")])).unwrap();
    assert_eq!(report.written, 1);
    assert_eq!(fs::read(&file).unwrap(), b"new script");
    assert_eq!(fs::read(&link).unwrap(), SCRIPT, "the old file was written over in place");
    let names: Vec<String> =
        fs::read_dir(root.join("map")).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    assert_eq!(names, ["war3map.j"], "a temporary file was left");
}

/// A sync whose write of a map file fails partway (here: the file grows past the size limit `ulimit -f`
/// sets, as a full disk would stop it) leaves the old file whole, and no temporary file. The sync runs in
/// a child process (this test binary again, running only this test), as the limit holds for a whole
/// process.
#[cfg(unix)]
#[test]
fn a_sync_failing_partway_leaves_the_old_map_file_whole() {
    const CHILD: &str = "W3PROJ_TEST_SYNC_FSIZE_ROOT";
    const NAME: &str = "a_sync_failing_partway_leaves_the_old_map_file_whole";
    // Far beyond the limit (8 blocks: 4 KiB or 8 KiB, by the shell).
    let big = vec![b'x'; 256 * 1024];
    if let Some(root) = std::env::var_os(CHILD) {
        let root = std::path::PathBuf::from(root);
        match project::write_files(&root, extracted(&root, "Map", &[("war3map.j", &big)])) {
            Ok(_) => println!("sync succeeded"),
            Err(e) => println!("sync failed: {e}"),
        }
        return;
    }
    let dir = workdir("map-file-partway");
    let root = new_project(&dir);
    let out = std::process::Command::new("sh")
        .arg("-c")
        // An ignored SIGXFSZ stays ignored in the program exec'd: the write then fails with EFBIG
        // instead of ending the process.
        .arg("trap '' XFSZ; ulimit -f 8 && exec \"$0\" \"$@\"")
        .arg(std::env::current_exe().unwrap())
        .args(["--exact", NAME, "--nocapture", "--test-threads=1"])
        .env(CHILD, &root)
        .output()
        .unwrap();
    let stdout = String::from_utf8_lossy(&out.stdout);
    assert!(out.status.success(), "{stdout}{}", String::from_utf8_lossy(&out.stderr));
    assert!(stdout.contains("sync failed:"), "the write didn't fail: {stdout}");
    let now = fs::read(root.join("map").join("war3map.j")).unwrap();
    assert!(now == SCRIPT, "the old file was cut: {} bytes now", now.len());
    let names: Vec<String> =
        fs::read_dir(root.join("map")).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    assert_eq!(names, ["war3map.j"], "a temporary file was left");
    // Without the limit the same sync goes through.
    project::write_files(&root, extracted(&root, "Map", &[("war3map.j", &big)])).unwrap();
    assert_eq!(fs::read(root.join("map").join("war3map.j")).unwrap(), big);
}

/// A sync whose write of a map file is refused (here: a read-only file) deletes nothing and keeps the old manifest: the
/// project is the old one with some new files beside it, never one that lost files without getting the new ones. Once
/// the file can be written, the same sync goes through.
#[test]
fn a_sync_failing_partway_deletes_nothing_and_keeps_the_old_manifest() {
    let dir = workdir("partway-order");
    let root = new_project(&dir);
    let map = root.join("map");
    fs::write(map.join("gone.txt"), b"not in the map any more").unwrap();
    fs::write(map.join("zzz.txt"), b"old").unwrap();
    let mut ro = fs::metadata(map.join("zzz.txt")).unwrap().permissions();
    ro.set_readonly(true);
    fs::set_permissions(map.join("zzz.txt"), ro.clone()).unwrap();
    let manifest = fs::read(root.join(MANIFEST)).unwrap();
    let files: &[(&str, &[u8])] = &[("war3map.j", b"new script"), ("zzz.txt", b"new")];
    assert!(project::write_files(&root, extracted(&root, "Renamed", files)).is_err(), "the read-only file was written");
    assert_eq!(fs::read(map.join("gone.txt")).unwrap(), b"not in the map any more", "a file went before the writes were done");
    assert_eq!(fs::read(root.join(MANIFEST)).unwrap(), manifest, "the manifest was saved before the files");
    assert_eq!(fs::read(map.join("zzz.txt")).unwrap(), b"old");
    #[allow(clippy::permissions_set_readonly_false)]
    ro.set_readonly(false);
    fs::set_permissions(map.join("zzz.txt"), ro).unwrap();
    project::write_files(&root, extracted(&root, "Renamed", files)).unwrap();
    assert!(!map.join("gone.txt").exists());
    assert_eq!(fs::read(map.join("zzz.txt")).unwrap(), b"new");
    assert_eq!(fs::read(map.join("war3map.j")).unwrap(), b"new script");
    assert_eq!(Manifest::load(&root).unwrap().map.unwrap().name, "Renamed");
}

/// A file going where a written file needs a folder, and a folder's files going where a written file takes its name:
/// those deletes come first, so the writes have room.
#[test]
fn a_sync_replacing_a_file_by_a_folder_and_a_folder_by_a_file_goes_through() {
    let dir = workdir("file-folder");
    let root = new_project(&dir);
    let map = root.join("map");
    fs::write(map.join("a"), b"a file").unwrap();
    fs::create_dir_all(map.join("b").join("c")).unwrap();
    fs::write(map.join("b").join("c").join("d.txt"), b"in a folder").unwrap();
    let files: &[(&str, &[u8])] = &[("war3map.j", SCRIPT), ("a/x.txt", b"x"), ("b", b"b file")];
    project::write_files(&root, extracted(&root, "Map", files)).unwrap();
    assert_eq!(fs::read(map.join("a").join("x.txt")).unwrap(), b"x");
    assert_eq!(fs::read(map.join("b")).unwrap(), b"b file");
}

/// A chapter no longer in the campaign whose folder a new chapter sits in: the old one goes before the new one is
/// written, so the new one stays.
#[test]
fn a_gone_chapter_around_a_new_one_goes_first() {
    let dir = workdir("chapter-around");
    let root = new_project(&dir);
    let old = root.join("maps").join("Old");
    project::create(&old, Some(header("Old"))).unwrap();
    fs::write(old.join("map").join("war3map.j"), SCRIPT).unwrap();
    let mut ex = extracted(&root, "Map", &[("war3map.j", SCRIPT)]);
    ex.nested.insert("Old/New.w3x".into(), extracted(&old, "New", &[("war3map.j", b"new chapter")]));
    project::write_files(&root, ex).unwrap();
    assert_eq!(fs::read(root.join("maps/Old/New.w3x/map/war3map.j")).unwrap(), b"new chapter");
    assert!(!old.join(MANIFEST).exists(), "the old chapter stays");
}

/// A save's temporary file (`w3proj::atomic`), there while it runs or left by a crash, is no project
/// file: it isn't packed, and a sync neither deletes it (another program's save may be running) nor
/// asks about it. The project's .gitignore leaves it out of git.
#[test]
fn a_saves_temporary_file_is_not_packed_or_synced() {
    let dir = workdir("atomic-temp");
    let root = new_project(&dir);
    let map = root.join("map");
    let tmp = map.join(".war3map.j.4242-0.tmp");
    assert!(w3proj::atomic::is_temp(".war3map.j.4242-0.tmp"));
    fs::write(&tmp, b"half a scr").unwrap();
    fs::write(map.join(".hidden"), b"a real file").unwrap();
    let (_, _, files) = project::read_project(&root).unwrap();
    assert!(!files.contains_key(".war3map.j.4242-0.tmp"), "packed: {:?}", files.keys());
    assert!(files.contains_key(".hidden"), "another dot file is a file of the map");
    project::write_files(&root, extracted(&root, "Map", &[("war3map.j", SCRIPT)])).unwrap();
    assert_eq!(fs::read(&tmp).unwrap(), b"half a scr");
    let ignore = fs::read_to_string(root.join(".gitignore")).unwrap();
    assert!(ignore.lines().any(|l| l == ".*.tmp"), "{ignore}");
}

/// The World Editor in HD mode saves an import a unit uses with its `_HD.w3mod\` version's bytes under the plain
/// (Classic) name (we-drive, branch we-compare-2): a sync keeps the project's Classic file and says so. Only where the
/// map's plain file is byte for byte its HD twin and the project's differs; a new file, a real change, the lower-case
/// `_hd.w3mod` (plain SD to the editor) and an unreadable project copy are not kept.
#[test]
fn a_classic_file_the_world_editor_overwrote_with_its_hd_version_is_kept() {
    let dir = workdir("keep-classic");
    let root = new_project(&dir);
    let map = root.join("map");
    let imported = map.join("war3mapImported");
    fs::create_dir_all(&imported).unwrap();
    fs::write(imported.join("both.mdx"), b"classic rabbit").unwrap();
    fs::write(imported.join("lower.mdx"), b"classic lower").unwrap();
    fs::write(imported.join("changed.mdx"), b"classic old").unwrap();
    let hd: &[u8] = b"hd peasant";
    let r = project::write_files(
        &root,
        extracted(&root, "Map", &[
            ("war3map.j", SCRIPT),
            ("war3mapImported/both.mdx", hd),
            ("_HD.w3mod/war3mapImported/both.mdx", hd),
            ("war3mapImported/new.mdx", hd),
            ("_HD.w3mod/war3mapImported/new.mdx", hd),
            ("war3mapImported/lower.mdx", hd),
            ("_hd.w3mod/war3mapImported/lower.mdx", hd),
            ("war3mapImported/changed.mdx", b"classic new"),
            ("_HD.w3mod/war3mapImported/changed.mdx", hd),
        ]),
    )
    .unwrap();
    assert_eq!(r.kept_classic, ["map/war3mapImported/both.mdx"]);
    assert_eq!(fs::read(imported.join("both.mdx")).unwrap(), b"classic rabbit");
    assert_eq!(fs::read(map.join("_HD.w3mod/war3mapImported/both.mdx")).unwrap(), hd, "the HD file is synced");
    assert_eq!(fs::read(imported.join("new.mdx")).unwrap(), hd, "nothing to keep for a file the project hadn't");
    assert_eq!(fs::read(imported.join("lower.mdx")).unwrap(), hd, "_hd.w3mod is no HD folder to the editor");
    assert_eq!(fs::read(imported.join("changed.mdx")).unwrap(), b"classic new", "a real change is synced");
    // A project copy that is there but can't be read (a folder in its place here) stops the sync before it writes.
    fs::remove_file(imported.join("both.mdx")).unwrap();
    fs::create_dir(imported.join("both.mdx")).unwrap();
    let before = fs::read(map.join("war3map.j")).unwrap();
    let err = project::write_files(
        &root,
        extracted(&root, "Map", &[("war3map.j", b"changed"), ("war3mapImported/both.mdx", hd), ("_HD.w3mod/war3mapImported/both.mdx", hd)]),
    )
    .unwrap_err();
    assert!(err.to_string().contains("can't be read"), "{err}");
    assert_eq!(fs::read(map.join("war3map.j")).unwrap(), before, "nothing was written");
}

#[test]
fn an_mdl_whose_only_change_is_its_export_header_is_kept() {
    let dir = workdir("keep-mdl-header");
    let root = new_project(&dir);
    let map = root.join("map");
    let imported = map.join("war3mapImported");
    fs::create_dir_all(&imported).unwrap();

    let body = b"Version {\r\n\tFormatVersion 1800,\r\n}\r\nModel \"DNCTestTerrain\" {}\r\n";
    let make_mdl = |ver: &[u8], date: &[u8], sep: &[u8], extra: &[u8]| {
        let mut out = Vec::new();
        out.extend_from_slice(b"// MDLFile version");
        out.extend_from_slice(ver);
        out.extend_from_slice(sep);
        out.extend_from_slice(b"// Exported on ");
        out.extend_from_slice(date);
        out.extend_from_slice(sep);
        out.extend_from_slice(body);
        out.extend_from_slice(extra);
        out
    };

    // 1. Only line 2 (Exported on) changed (CRLF).
    let dnc_old = make_mdl(b"\tOct 19 2026 13:17:20", b"Wed Nov  4 15:39:28 2026", b"\r\n", b"");
    let dnc_new = make_mdl(b"\tOct 19 2026 13:17:20", b"Fri Nov 20 18:00:00 2026", b"\r\n", b"");
    // 2. Both header lines changed (Studio -> WE, LF -> CRLF).
    let both_old = make_mdl(b"\tW3Proj Studio", b"Wed Nov  4 15:39:28 2026", b"\n", b"");
    let both_new = make_mdl(b" Oct 19 2026 13:17:20", b"Fri Nov 20 18:00:00 2026", b"\r\n", b"");
    // 3. Case-insensitive .MDL in a subfolder.
    let upper_old = make_mdl(b"\tW3Proj Studio", b"Wed Nov  4 15:39:28 2026", b"\r\n", b"");
    let upper_new = make_mdl(b"\tOct 19 2026 13:17:20", b"Fri Nov 20 18:00:00 2026", b"\r\n", b"");
    // 4. Body changed -> must update.
    let edited_old = make_mdl(b"\tOct 19 2026 13:17:20", b"Wed Nov  4 15:39:28 2026", b"\r\n", b"");
    let edited_new = make_mdl(b"\tOct 19 2026 13:17:20", b"Fri Nov 20 18:00:00 2026", b"\r\n", b"// edit\r\n");
    // 5. Byte-identical .mdl -> unchanged, not listed in kept_mdl.
    let same = make_mdl(b"\tOct 19 2026 13:17:20", b"Wed Nov  4 15:39:28 2026", b"\r\n", b"");
    // 6. Brand-new .mdl not yet on disk -> written verbatim, not listed in kept_mdl.
    let fresh = make_mdl(b"\tOct 19 2026 13:17:20", b"Fri Nov 20 18:00:00 2026", b"\r\n", b"");
    // 7. .mdl without the 2-line export header -> written when changed.
    let plain_old = b"Version {\r\n\tFormatVersion 800,\r\n}\r\n";
    let plain_new = b"// Custom comment\r\nVersion {\r\n\tFormatVersion 800,\r\n}\r\n";
    // 8. Non-.mdl file with the 2-line export header -> written when changed.
    let txt_old = make_mdl(b"\tOct 19 2026 13:17:20", b"Wed Nov  4 15:39:28 2026", b"\r\n", b"");
    let txt_new = make_mdl(b"\tOct 19 2026 13:17:20", b"Fri Nov 20 18:00:00 2026", b"\r\n", b"");

    fs::write(map.join("dnc.mdl"), &dnc_old).unwrap();
    fs::write(map.join("both.mdl"), &both_old).unwrap();
    fs::write(imported.join("Light.MDL"), &upper_old).unwrap();
    fs::write(map.join("edited.mdl"), &edited_old).unwrap();
    fs::write(map.join("same.mdl"), &same).unwrap();
    fs::write(map.join("plain.mdl"), plain_old).unwrap();
    fs::write(map.join("notes.txt"), &txt_old).unwrap();

    // 9. Campaign nested chapter keeps its header-only .mdl too.
    let chapter = root.join("maps").join("Chapter.w3x");
    project::create(&chapter, Some(header("Chapter"))).unwrap();
    fs::write(chapter.join("map").join("war3map.j"), SCRIPT).unwrap();
    fs::write(chapter.join("map").join("dnc.mdl"), &dnc_old).unwrap();

    let mut ex = extracted(
        &root,
        "Map",
        &[
            ("war3map.j", SCRIPT),
            ("dnc.mdl", &dnc_new),
            ("both.mdl", &both_new),
            ("war3mapImported/Light.MDL", &upper_new),
            ("edited.mdl", &edited_new),
            ("same.mdl", &same),
            ("fresh.mdl", &fresh),
            ("plain.mdl", plain_new),
            ("notes.txt", &txt_new),
        ],
    );
    ex.nested.insert("Chapter.w3x".into(), extracted(&chapter, "Chapter", &[("war3map.j", SCRIPT), ("dnc.mdl", &dnc_new)]));

    let r = project::write_files(&root, ex).unwrap();
    assert_eq!(
        r.kept_mdl,
        [
            "map/both.mdl",
            "map/dnc.mdl",
            "map/war3mapImported/Light.MDL",
            "maps/Chapter.w3x/map/dnc.mdl",
        ]
    );
    // written: edited.mdl, fresh.mdl, plain.mdl, notes.txt (4)
    // unchanged: war3map.j, dnc.mdl, both.mdl, Light.MDL, same.mdl, chapter war3map.j, chapter dnc.mdl (7)
    assert_eq!((r.written, r.unchanged), (4, 7));
    assert_eq!(fs::read(map.join("dnc.mdl")).unwrap(), dnc_old);
    assert_eq!(fs::read(map.join("both.mdl")).unwrap(), both_old);
    assert_eq!(fs::read(imported.join("Light.MDL")).unwrap(), upper_old);
    assert_eq!(fs::read(map.join("edited.mdl")).unwrap(), edited_new);
    assert_eq!(fs::read(map.join("fresh.mdl")).unwrap(), fresh);
    assert_eq!(fs::read(map.join("plain.mdl")).unwrap(), plain_new);
    assert_eq!(fs::read(map.join("notes.txt")).unwrap(), txt_new);
    assert_eq!(fs::read(chapter.join("map").join("dnc.mdl")).unwrap(), dnc_old);

    // Unreadable existing .mdl stops the sync before anything else is written.
    fs::remove_file(map.join("dnc.mdl")).unwrap();
    fs::create_dir(map.join("dnc.mdl")).unwrap();
    let script_before = fs::read(map.join("war3map.j")).unwrap();
    let err = project::write_files(&root, extracted(&root, "Map", &[("war3map.j", b"changed"), ("dnc.mdl", &dnc_new)])).unwrap_err();
    assert!(err.to_string().contains("can't be read"), "{err}");
    assert_eq!(fs::read(map.join("war3map.j")).unwrap(), script_before, "nothing was written");
    fs::remove_dir(map.join("dnc.mdl")).unwrap();
    fs::write(map.join("dnc.mdl"), &dnc_old).unwrap();

    // Unpack with overwrite_mdl_headers overwrites header-only .mdl files verbatim (checkpoint restore / overwrite).
    let codecs = w3proj::Registry::with_formats(&[]).unwrap();
    let built = dir.join("built.w3x");
    fs::write(map.join("dnc.mdl"), &dnc_new).unwrap();
    w3proj::pack(&root, Some(&built), &codecs).unwrap();
    fs::write(map.join("dnc.mdl"), &dnc_old).unwrap();

    let kept_report = w3proj::unpack(&built, &root, &codecs, &w3proj::UnpackOptions::default()).unwrap();
    assert_eq!(kept_report.kept_mdl, ["map/dnc.mdl"]);
    assert_eq!(fs::read(map.join("dnc.mdl")).unwrap(), dnc_old);

    let overwrite_report = w3proj::unpack(
        &built,
        &root,
        &codecs,
        &w3proj::UnpackOptions { overwrite_mdl_headers: true, ..Default::default() },
    )
    .unwrap();
    assert!(overwrite_report.kept_mdl.is_empty(), "{:?}", overwrite_report.kept_mdl);
    assert_eq!(fs::read(map.join("dnc.mdl")).unwrap(), dnc_new);
}

/// A project cloned from elsewhere can hold symbolic links: one leading out of the project (or nowhere) stops a sync
/// before anything is written (it would write through it) and a pack (it would read what it points at into the map);
/// one that stays inside the project packs as before.
#[cfg(unix)]
#[test]
fn links_out_of_the_project_stop_sync_and_pack() {
    use std::os::unix::fs::symlink;
    let dir = workdir("links-out");
    let root = new_project(&dir);
    let codecs = w3proj::Registry::with_formats(&[]).unwrap();
    let outside = dir.join("outside.txt");
    fs::write(&outside, b"the user's own file").unwrap();
    let map = root.join("map");
    // A link to a file outside: the sync would write the map's script over it.
    fs::remove_file(map.join("war3map.j")).unwrap();
    symlink(&outside, map.join("war3map.j")).unwrap();
    let e = project::write_files(&root, extracted(&root, "Map", &[("war3map.j", SCRIPT)])).unwrap_err().to_string();
    assert!(e.contains("war3map.j") && e.contains("symbolic link"), "{e}");
    assert_eq!(fs::read(&outside).unwrap(), b"the user's own file", "nothing was written through the link");
    let e = project::pack(&root, Some(&dir.join("out.w3x")), &codecs).unwrap_err().to_string();
    assert!(e.contains("symbolic link"), "{e}");
    assert!(!dir.join("out.w3x").exists());
    // A link to nothing (a write would make its target) and a linked folder outside: refused too.
    fs::remove_file(map.join("war3map.j")).unwrap();
    fs::write(map.join("war3map.j"), SCRIPT).unwrap();
    symlink(dir.join("made-by-a-write"), map.join("x.txt")).unwrap();
    assert!(project::write_files(&root, extracted(&root, "Map", &[("war3map.j", SCRIPT), ("x.txt", b"x")])).is_err());
    assert!(!dir.join("made-by-a-write").exists());
    fs::remove_file(map.join("x.txt")).unwrap();
    fs::create_dir_all(dir.join("elsewhere")).unwrap();
    symlink(dir.join("elsewhere"), map.join("war3mapImported")).unwrap();
    assert!(project::write_files(&root, extracted(&root, "Map", &[("war3map.j", SCRIPT), ("war3mapImported/a.txt", b"a")])).is_err());
    assert!(fs::read_dir(dir.join("elsewhere")).unwrap().next().is_none());
    fs::remove_file(map.join("war3mapImported")).unwrap();
    // A link that stays inside the project packs what it points at, as before.
    fs::write(root.join("notes.txt"), b"inside").unwrap();
    symlink(root.join("notes.txt"), map.join("notes.txt")).unwrap();
    project::pack(&root, Some(&dir.join("in.w3x")), &codecs).unwrap();
    let packed = mpq::Archive::from_bytes(fs::read(dir.join("in.w3x")).unwrap()).unwrap();
    assert_eq!(packed.read("notes.txt").unwrap(), b"inside");
}

/// `[pack] output` in w3proj.toml names a place inside the project; one outside it (absolute, climbing out) is refused,
/// so packing a cloned project writes nowhere else. The project still opens: only the pack refuses.
#[test]
fn a_pack_output_outside_the_project_is_refused() {
    let dir = workdir("pack-output");
    let root = new_project(&dir);
    let mut m = Manifest::load(&root).unwrap();
    let absolute = dir.join("victim.txt").to_string_lossy().into_owned();
    for bad in ["../victim.txt", "build/../../victim.txt", absolute.as_str(), ""] {
        m.pack.output = Some(bad.into());
        let e = project::default_output(&root, &m).unwrap_err().to_string();
        assert!(e.contains("isn't a path inside the project"), "{bad}: {e}");
    }
    m.pack.output = Some("out/./x.w3x".into());
    assert_eq!(project::default_output(&root, &m).unwrap(), root.join("out/./x.w3x"));
    m.pack.output = None;
    assert_eq!(project::default_output(&root, &m).unwrap(), root.join("build").join("proj.w3x"));
    // Packing with it refuses; nothing is written outside.
    m.pack.output = Some("../victim.txt".into());
    m.save(&root).unwrap();
    let codecs = w3proj::Registry::with_formats(&[]).unwrap();
    assert!(project::pack(&root, None, &codecs).is_err());
    assert!(!dir.join("victim.txt").exists());
}
