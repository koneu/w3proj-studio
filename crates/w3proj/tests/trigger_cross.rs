//! The binary files of `tests/fixtures/trigger-cross` are read by `app/src/lib/triggers/crosswtg.test.ts` too:
//! each side's parser and writer must give every file back byte for byte, and the nesting limit must fall at the
//! same level. Keeps wtg.rs/wct.rs and wtg.ts from drifting apart (their limits are kept equal by comments only).

use std::fs;
use std::path::{Path, PathBuf};

use w3proj::triggerdata::TriggerData;
use w3proj::{wct, wtg};

fn dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/trigger-cross")
}

fn read(name: &str) -> Vec<u8> {
    fs::read(dir().join(name)).unwrap()
}

fn data() -> TriggerData {
    TriggerData::parse(&fs::read_to_string(dir().join("TriggerData.txt")).unwrap())
}

#[test]
fn wtg_files_come_back_byte_for_byte() {
    for name in ["reforged.wtg", "classic7.wtg", "classic4.wtg", "depth128.wtg"] {
        let b = read(name);
        // Reading recurses: the nesting fixtures want the stack the app's backend threads have.
        let d = data();
        let back = std::thread::Builder::new()
            .stack_size(64 << 20)
            .spawn(move || wtg::write(&wtg::parse(&b, &d).unwrap()))
            .unwrap()
            .join()
            .unwrap();
        assert_eq!(back, read(name), "{name}");
        // Control: a byte more is not accepted, so the equality is not vacuous.
        let mut longer = read(name);
        longer.push(0);
        assert!(wtg::parse(&longer, &data()).is_err(), "{name} plus a byte");
    }
}

#[test]
fn the_nesting_limit_falls_where_the_typescript_one_does() {
    let e = wtg::parse(&read("depth129.wtg"), &data()).unwrap_err().to_string();
    assert!(e.contains("nested more than 128 levels"), "{e}");
}

#[test]
fn wct_files_come_back_byte_for_byte() {
    for name in ["reforged.wct", "classic.wct", "classic0.wct"] {
        let b = read(name);
        assert_eq!(wct::write(&wct::parse(&b).unwrap()), b, "{name}");
        let mut longer = b.clone();
        longer.push(0);
        assert!(wct::parse(&longer).is_err(), "{name} plus a byte");
    }
}
