//! Old maps saved on a Windows with another code page list their imports' names in `(listfile)` in that code page's
//! bytes (Korean CP949, Russian CP1251, German CP1252), which aren't UTF-8; the archive hashes those bytes. Unpack names
//! such a file from its listfile bytes, stores it under `%XX` of them (ASCII, valid on Windows and Linux), and pack
//! writes it back under the same bytes: the same hash, and the same line in the new (listfile).

use std::path::{Path, PathBuf};

use mpq::crypto::{hash_bytes, HASH_NAME_A, HASH_NAME_B};
use mpq::{Archive, ArchiveBuilder, WriteOptions};
use w3proj::project::{self, UnpackOptions};
use w3proj::Registry;

/// Raw archive name, its project path below `map/`, its contents.
const FILES: &[(&[u8], &str, &[u8])] = &[
    // CP949 "효과"
    (b"war3mapImported\\\xC8\xBF\xB0\xFA.mdx", "war3mapImported/%C8%BF%B0%FA.mdx", b"MDLX korean"),
    // CP1251 "Тест"
    (b"war3mapImported\\\xD2\xE5\xF1\xF2.blp", "war3mapImported/%D2%E5%F1%F2.blp", b"BLP1 russian"),
    // CP1252 "Übung"
    (b"\xDCbung.mp3", "%DCbung.mp3", b"ID3 german"),
];

fn dir(tag: &str) -> PathBuf {
    let d = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("listfile-codepage-{tag}"));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

/// The slot whose name hashes are those of `raw`, found by the hashes alone (not by a name lookup).
fn slot_of(a: &Archive, raw: &[u8]) -> Option<mpq::Slot> {
    let (ha, hb) = (hash_bytes(raw, HASH_NAME_A), hash_bytes(raw, HASH_NAME_B));
    a.slots().into_iter().find(|s| s.hash.hash_a == ha && s.hash.hash_b == hb)
}

/// A map as an old World Editor on such a Windows saved it: its (listfile) holds the names' raw bytes.
fn original(d: &Path) -> PathBuf {
    let mut b = ArchiveBuilder::new(WriteOptions { listfile: false, ..WriteOptions::default() });
    b.add("war3map.w3i", vec![28, 0, 0, 0]);
    let mut list: Vec<u8> = b"war3map.w3i".to_vec();
    for (raw, _, data) in FILES {
        b.add(&mpq::name::decode_name(raw), data.to_vec());
        list.extend_from_slice(b"\r\n");
        list.extend_from_slice(raw);
    }
    b.add("(listfile)", list);
    let path = d.join("original.w3x");
    std::fs::write(&path, b.write(b"HM3W\0\0\0\0").unwrap()).unwrap();
    path
}

#[test]
fn a_code_page_listfile_name_is_recovered_unpacked_to_a_usable_path_and_packed_back_to_its_bytes() {
    let d = dir("roundtrip");
    let map = original(&d);
    let orig = Archive::open(&map).unwrap();
    for (raw, _, data) in FILES {
        let slot = slot_of(&orig, raw).unwrap_or_else(|| panic!("control: the original hashes {raw:?} as bytes"));
        assert_eq!(orig.read_block(&slot.block, None).unwrap(), *data);
    }

    let codecs = Registry::empty();
    let proj = d.join("proj");
    let report = project::unpack(&map, &proj, &codecs, &UnpackOptions::default()).unwrap();
    assert!(report.unnamed.is_empty(), "every file named from (listfile): {:?}", report.unnamed);
    for (_, path, data) in FILES {
        assert!(path.is_ascii(), "{path}");
        let on_disk = w3proj::paths::join_rel(&proj.join("map"), path);
        assert_eq!(std::fs::read(&on_disk).unwrap_or_else(|e| panic!("{}: {e}", on_disk.display())), *data);
    }
    assert!(!proj.join("unnamed").exists() || std::fs::read_dir(proj.join("unnamed")).unwrap().next().is_none());

    let out = d.join("packed.w3x");
    project::pack(&proj, Some(&out), &codecs).unwrap();
    let packed = Archive::open(&out).unwrap();
    let list = packed.read("(listfile)").unwrap();
    let lines: Vec<&[u8]> = list.split(|&b| b == b'\n').map(|l| l.strip_suffix(b"\r").unwrap_or(l)).collect();
    for (raw, _, data) in FILES {
        let slot = slot_of(&packed, raw).unwrap_or_else(|| panic!("the packed map hashes {raw:?} as the original did"));
        assert_eq!(packed.read_block(&slot.block, None).unwrap(), *data);
        assert!(lines.contains(raw), "the new (listfile) lists {raw:?} in its bytes: {list:?}");
    }
}

/// Unpacked again, the packed map gives the same project: the names are stable through any number of round trips.
#[test]
fn the_packed_map_unpacks_to_the_same_paths() {
    let d = dir("again");
    let codecs = Registry::empty();
    project::unpack(&original(&d), &d.join("p1"), &codecs, &UnpackOptions::default()).unwrap();
    project::pack(&d.join("p1"), Some(&d.join("packed.w3x")), &codecs).unwrap();
    let report = project::unpack(&d.join("packed.w3x"), &d.join("p2"), &codecs, &UnpackOptions::default()).unwrap();
    assert!(report.unnamed.is_empty(), "{:?}", report.unnamed);
    for (_, path, data) in FILES {
        assert_eq!(std::fs::read(w3proj::paths::join_rel(&d.join("p2").join("map"), path)).unwrap(), *data, "{path}");
    }
}
