//! A pack hands its files over (`encode_files_owned`, freeing each as it is encoded): the archive files are those
//! `encode_files_noting` makes of the same files, with the same warnings, and a clash of two files is still found.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use w3proj::project::{encode_files_noting, encode_files_owned, read_project};
use w3proj::Registry;

fn fixture() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/mini-map")
}

#[test]
fn files_handed_over_encode_as_files_lent() {
    let codecs = Registry::with_formats(&[]).unwrap();
    let (manifest, _, files) = read_project(&fixture()).unwrap();
    let raw = &manifest.pack.raw;
    let (mut lent_notes, mut owned_notes) = (Vec::new(), Vec::new());
    let lent = encode_files_noting(&files, raw, &codecs, &mut lent_notes).unwrap();
    assert!(lent.len() > 10 && lent.keys().any(|k| k == "war3map.w3e"), "control: the mini map's files encode {:?}", lent.keys());
    let owned = encode_files_owned(files.clone(), raw, &codecs, &mut owned_notes).unwrap();
    assert_eq!(owned, lent);
    assert_eq!(owned_notes, lent_notes);

    // Two project files for one archive file: refused either way, with the same message.
    let mut clash: BTreeMap<String, Vec<u8>> = files;
    clash.insert("war3map.w3e".into(), b"raw terrain".to_vec());
    let lent = encode_files_noting(&clash, raw, &codecs, &mut Vec::new()).unwrap_err().to_string();
    let owned = encode_files_owned(clash, raw, &codecs, &mut Vec::new()).unwrap_err().to_string();
    assert!(lent.contains("both map to archive file"), "{lent}");
    assert_eq!(owned, lent);
}
