//! A damaged game install must give an error, not a crash, a hang or a 4 GiB allocation. Each case
//! builds a tiny install (`.build.info`, a build config, one `.idx` and `data.000` holding the
//! encoding file) that `Storage::open` reads, and damages one number in it. The control: the
//! undamaged install opens and maps its one content key.
//!
//! The test binary's allocator records the largest single allocation per thread and refuses any
//! over 1 GiB, so a regression fails the run instead of taking the machine's memory.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::path::{Path, PathBuf};

use casc::Storage;

struct Watch;

const REFUSE: usize = 1 << 30;

thread_local! {
    static PEAK: Cell<usize> = const { Cell::new(0) };
}

fn note(size: usize) {
    let _ = PEAK.try_with(|p| p.set(p.get().max(size)));
}

unsafe impl GlobalAlloc for Watch {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        note(layout.size());
        if layout.size() > REFUSE {
            return std::ptr::null_mut();
        }
        unsafe { System.alloc(layout) }
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        note(layout.size());
        if layout.size() > REFUSE {
            return std::ptr::null_mut();
        }
        unsafe { System.alloc_zeroed(layout) }
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        unsafe { System.dealloc(ptr, layout) }
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        note(new_size);
        if new_size > REFUSE {
            return std::ptr::null_mut();
        }
        unsafe { System.realloc(ptr, layout, new_size) }
    }
}

#[global_allocator]
static ALLOC: Watch = Watch;

const LIMIT: usize = 4 << 20;

const BUILD_KEY: &str = "00112233445566778899aabbccddeeff";
const ENC_CKEY: [u8; 16] = [0xc0; 16];
const ENC_EKEY: [u8; 16] = [0xe0; 16];
const FILE_CKEY: [u8; 16] = [0x11; 16];
const FILE_EKEY: [u8; 16] = [0x22; 16];

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// What `install` writes; each test damages one part.
struct Parts {
    build_key: String,
    idx: Vec<u8>,
    data: Vec<u8>,
}

/// The encoding file: one 1 KiB page mapping FILE_CKEY to FILE_EKEY.
fn encoding() -> Vec<u8> {
    let mut d = b"EN".to_vec();
    d.push(1);
    d.extend([16, 16]);
    d.extend(1u16.to_be_bytes()); // page size, KiB
    d.extend(1u16.to_be_bytes()); // espec page size
    d.extend(1u32.to_be_bytes()); // page count
    d.extend(0u32.to_be_bytes()); // espec page count
    d.push(0);
    d.extend(0u32.to_be_bytes()); // espec size
    d.extend([0u8; 32]); // page index
    let mut page = vec![1u8, 0, 0, 0, 0, 0];
    page.extend(FILE_CKEY);
    page.extend(FILE_EKEY);
    page.resize(1024, 0);
    d.extend(page);
    d
}

/// Where the encoding file's page size and page count lie.
const PAGE_SIZE_AT: usize = 5;
const PAGE_COUNT_AT: usize = 9;

fn blte(body: &[u8]) -> Vec<u8> {
    [b"BLTE\0\0\0\0N".as_slice(), body].concat()
}

/// An index with one entry: ENC_EKEY at offset 0 of data.000, `size` bytes.
fn idx(size: u32) -> Vec<u8> {
    let mut d = 16u32.to_le_bytes().to_vec(); // header length after the first 8 bytes
    d.extend(0u32.to_le_bytes());
    d.extend(7u16.to_le_bytes());
    d.extend([0, 0, 4, 5, 9, 30]); // bucket, extra, size, offset and key lengths, offset bits
    d.extend([0u8; 8]);
    d.resize(32, 0);
    d.extend(18u32.to_le_bytes()); // entries' length
    d.extend(0u32.to_le_bytes());
    d.extend(&ENC_EKEY[..9]);
    d.extend([0u8; 5]); // archive 0, offset 0
    d.extend(size.to_le_bytes());
    d
}

/// Where the index's offset bits and its entry's size lie.
const OFFSET_BITS_AT: usize = 15;
const ENTRY_SIZE_AT: usize = 40 + 14;

fn parts() -> Parts {
    let mut data = vec![0u8; 30];
    data.extend(blte(&encoding()));
    Parts {
        build_key: BUILD_KEY.into(),
        idx: idx(data.len() as u32),
        data,
    }
}

fn install(name: &str, p: &Parts) -> PathBuf {
    let root = Path::new(env!("CARGO_TARGET_TMPDIR")).join("casc-hostile").join(name);
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(root.join("Data/data")).unwrap();
    std::fs::write(
        root.join(".build.info"),
        format!("Product!STRING:0|Version!STRING:0|Build Key!HEX:16|Active!DEC:1\nw3|1.0|{}|1\n", p.build_key),
    )
    .unwrap();
    let k = BUILD_KEY;
    let cfg = root.join("Data/config").join(&k[0..2]).join(&k[2..4]);
    std::fs::create_dir_all(&cfg).unwrap();
    std::fs::write(cfg.join(k), format!("encoding = {} {}\n", hex(&ENC_CKEY), hex(&ENC_EKEY))).unwrap();
    std::fs::write(root.join("Data/data/0000000001.idx"), &p.idx).unwrap();
    std::fs::write(root.join("Data/data/data.000"), &p.data).unwrap();
    root
}

/// Opens the install in a thread with a time limit; the result's text and the largest allocation.
fn open(name: &str, p: Parts) -> (Result<(), String>, usize) {
    let root = install(name, &p);
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        PEAK.with(|c| c.set(0));
        let res = std::panic::catch_unwind(|| Storage::open(&root, "w3").map(|s| s.ekey_for(&FILE_CKEY)));
        let most = PEAK.with(|c| c.get());
        let res = match res {
            Ok(Ok(Some(k))) if k == FILE_EKEY => Ok(()),
            Ok(Ok(other)) => Err(format!("opened, content key maps to {other:?}")),
            Ok(Err(e)) => Err(format!("error: {e}")),
            Err(_) => Err("PANIC".into()),
        };
        let _ = tx.send((res, most));
    });
    rx.recv_timeout(std::time::Duration::from_secs(20))
        .unwrap_or_else(|_| panic!("{name}: opening the install did not finish in 20 s"))
}

fn assert_refused(name: &str, p: Parts) {
    let (res, most) = open(name, p);
    let err = res.expect_err(&format!("{name}: a damaged install opened"));
    assert!(err.starts_with("error: "), "{name}: {err}");
    assert!(most <= LIMIT, "{name}: reserved {most} bytes for a tiny install");
}

#[test]
fn the_undamaged_install_opens() {
    let (res, most) = open("control", parts());
    res.unwrap();
    assert!(most <= LIMIT);
}

#[test]
fn an_index_entry_claiming_4_gib_reserves_no_4_gib() {
    let mut p = parts();
    p.idx[ENTRY_SIZE_AT..ENTRY_SIZE_AT + 4].copy_from_slice(&u32::MAX.to_le_bytes());
    assert_refused("entry-size", p);
}

#[test]
fn an_encoding_file_claiming_4_billion_pages_is_refused_quickly() {
    let mut p = parts();
    let at = 30 + 9 + PAGE_COUNT_AT;
    p.data[at..at + 4].copy_from_slice(&u32::MAX.to_be_bytes());
    let (res, most) = open("page-count", p);
    // The page index now claims to run past the file, so no page is read: an empty map or an error
    // are both fine; what matters is no huge reservation and no crash.
    assert_ne!(res.as_ref().err().map(String::as_str), Some("PANIC"));
    assert!(most <= LIMIT, "reserved {most} bytes");
}

#[test]
fn an_encoding_file_with_pages_of_size_zero_does_not_hang() {
    let mut p = parts();
    let at = 30 + 9;
    p.data[at + PAGE_SIZE_AT..at + PAGE_SIZE_AT + 2].copy_from_slice(&0u16.to_be_bytes());
    p.data[at + PAGE_COUNT_AT..at + PAGE_COUNT_AT + 4].copy_from_slice(&u32::MAX.to_be_bytes());
    assert_refused("page-size-zero", p);
}

#[test]
fn a_short_build_key_is_refused() {
    for key in ["", "a", "abc", "ab\u{e9}x"] {
        let mut p = parts();
        p.build_key = key.into();
        assert_refused(&format!("build-key-{}", key.len()), p);
    }
}

#[test]
fn a_damaged_index_is_refused() {
    let base = parts().idx;
    let cases: Vec<(&str, Vec<u8>)> = vec![
        ("idx-empty", vec![]),
        ("idx-3-bytes", base[..3].to_vec()),
        ("idx-header-only", base[..12].to_vec()),
        ("idx-no-entries-length", base[..30].to_vec()),
        ("idx-offset-bits-64", {
            let mut d = base.clone();
            d[OFFSET_BITS_AT] = 64;
            d
        }),
        ("idx-offset-bits-255", {
            let mut d = base.clone();
            d[OFFSET_BITS_AT] = 255;
            d
        }),
        ("idx-header-length-huge", {
            let mut d = base.clone();
            d[..4].copy_from_slice(&0x7fff_fff0u32.to_le_bytes());
            d
        }),
    ];
    for (name, idx) in cases {
        let mut p = parts();
        p.idx = idx;
        assert_refused(name, p);
    }
}

#[test]
fn an_index_whose_entries_start_past_its_end_is_refused() {
    // The header length points the entries past the file's end.
    let mut p = parts();
    p.idx[..4].copy_from_slice(&20u32.to_le_bytes());
    p.idx.truncate(30);
    assert_refused("idx-entries-past-end", p);
}

#[test]
fn a_non_ascii_10_byte_idx_filename_does_not_panic() {
    let p = parts();
    let root = install("non-ascii-idx-stem", &p);
    // 10 UTF-8 bytes ("é" is 2 bytes + 8 ASCII chars), not ASCII: read_indices must skip it without panicking.
    std::fs::write(root.join("Data/data/\u{00e9}12345678.idx"), &p.idx).unwrap();
    let s = Storage::open(&root, "w3").expect("valid index still opens");
    assert_eq!(s.ekey_for(&FILE_CKEY), Some(FILE_EKEY));
}
