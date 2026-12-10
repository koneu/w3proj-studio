//! `pack_sizes`: what a pack weighs, file by file. The files' packed sizes plus the archive's own overhead are exactly
//! the packed map's size, and the sizes are those of the blocks `pack` writes (the same bytes, read back).

use std::fs;
use std::path::{Path, PathBuf};

use mpq::Archive;
use w3proj::{PackOptions, Registry};

fn copy_dir(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for e in fs::read_dir(from).unwrap() {
        let e = e.unwrap();
        if e.file_type().unwrap().is_dir() {
            copy_dir(&e.path(), &to.join(e.file_name()));
        } else {
            fs::copy(e.path(), to.join(e.file_name())).unwrap();
        }
    }
}

fn scratch(test: &str) -> PathBuf {
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("pack-sizes-{test}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn the_files_and_the_overhead_add_up_to_the_packed_maps_size() {
    let dir = scratch("sum");
    let project = dir.join("mini");
    copy_dir(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/mini-map"), &project);
    // Two imports made up here: bytes that compress (text) and bytes that don't (a pseudo-random run).
    let imported = project.join("map/war3mapImported");
    fs::create_dir_all(&imported).unwrap();
    fs::write(imported.join("zeros.txt"), vec![b'a'; 20_000]).unwrap();
    let mut noise = Vec::new();
    let mut x = 12345u32;
    for _ in 0..5000 {
        x = x.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        noise.push((x >> 24) as u8);
    }
    fs::write(imported.join("noise.bin"), &noise).unwrap();
    let codecs = Registry::default();

    let packed = dir.join("out.w3x");
    let report = w3proj::pack(&project, Some(&packed), &codecs).unwrap();
    let sizes = w3proj::pack_sizes(&project, &codecs, PackOptions::default()).unwrap();

    let file_len = fs::metadata(&packed).unwrap().len();
    assert_eq!(sizes.total, file_len);
    assert_eq!(sizes.total, report.bytes as u64);
    let listed: u64 = sizes.files.iter().map(|f| f.packed).sum();
    assert_eq!(listed + sizes.overhead, sizes.total);
    assert!(sizes.overhead > 0, "the header and the tables are not nothing");

    // Largest first, and the blocks are the archive's: the packed size is the block's, the size the file's.
    assert!(sizes.files.windows(2).all(|w| w[0].packed >= w[1].packed), "{:?}", sizes.files);
    let archive = Archive::open(&packed).unwrap();
    for f in &sizes.files {
        let slot = archive.find(&f.name).unwrap_or_else(|| panic!("{} is in the archive", f.name));
        assert_eq!((f.packed, f.size), (u64::from(slot.block.compressed_size), u64::from(slot.block.file_size)), "{}", f.name);
    }
    let by = |n: &str| sizes.files.iter().find(|f| f.name.eq_ignore_ascii_case(n)).unwrap_or_else(|| panic!("{n} listed: {:?}", sizes.files));
    let zeros = by("war3mapImported\\zeros.txt");
    assert_eq!(zeros.size, 20_000);
    assert!(zeros.packed < 1000, "compressed: {}", zeros.packed);
    let noise = by("war3mapImported\\noise.bin");
    assert!(noise.packed >= 5000, "stored as it is, plus its sector table: {}", noise.packed);
    assert!(sizes.files.iter().any(|f| f.name == "(listfile)"));
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn the_options_change_the_report_as_they_change_the_pack() {
    let dir = scratch("attributes");
    let project = dir.join("mini");
    copy_dir(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/mini-map"), &project);
    let codecs = Registry::default();
    let plain = w3proj::pack_sizes(&project, &codecs, PackOptions::default()).unwrap();
    let with = w3proj::pack_sizes(&project, &codecs, PackOptions { attributes: true, ..Default::default() }).unwrap();
    assert!(!plain.files.iter().any(|f| f.name == "(attributes)"), "control");
    assert!(with.files.iter().any(|f| f.name == "(attributes)"));
    let packed = dir.join("a.w3x");
    w3proj::pack_with(&project, Some(&packed), &codecs, PackOptions { attributes: true, ..Default::default() }).unwrap();
    assert_eq!(with.total, fs::metadata(&packed).unwrap().len());
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn bytes_that_are_not_an_archive_are_an_error() {
    assert!(w3proj::project::size_report_of(vec![1, 2, 3]).is_err());
    assert!(w3proj::project::size_report_of(Vec::new()).is_err());
}
