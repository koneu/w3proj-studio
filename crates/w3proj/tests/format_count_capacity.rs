//! A list's count comes from the file: the format engine may hold it to the bytes left, but each item is a JSON value
//! many times a byte's size, so reserving the whole count up front lets a file ask for far more memory than it holds.
//! The same goes for war3map.wtg's own reader. The test binary's allocator records, per thread, the largest single
//! allocation and the most memory held at once.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use w3proj::format::{decode, Definition, Source};
use w3proj::triggerdata::TriggerData;
use w3proj::wtg::{self, Item};

struct Watch;

thread_local! {
    static LARGEST: Cell<usize> = const { Cell::new(0) };
    static HELD: Cell<isize> = const { Cell::new(0) };
    static MOST_HELD: Cell<isize> = const { Cell::new(0) };
}

fn note(size: usize, change: isize) {
    let _ = LARGEST.try_with(|p| p.set(p.get().max(size)));
    let held = HELD.try_with(|h| {
        h.set(h.get() + change);
        h.get()
    });
    let _ = MOST_HELD.try_with(|m| m.set(m.get().max(held.unwrap_or(0))));
}

unsafe impl GlobalAlloc for Watch {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        note(layout.size(), layout.size() as isize);
        unsafe { System.alloc(layout) }
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        note(0, -(layout.size() as isize));
        unsafe { System.dealloc(ptr, layout) }
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        note(new_size, new_size as isize - layout.size() as isize);
        unsafe { System.realloc(ptr, layout, new_size) }
    }
}

#[global_allocator]
static ALLOC: Watch = Watch;

/// What `body` returns, the largest single allocation it made and the most it held at once.
fn watch<T>(body: impl FnOnce() -> T) -> (T, usize, usize) {
    LARGEST.with(|p| p.set(0));
    let before = HELD.with(Cell::get);
    MOST_HELD.with(|m| m.set(before));
    let out = body();
    (out, LARGEST.with(Cell::get), (MOST_HELD.with(Cell::get) - before) as usize)
}

#[test]
fn a_counted_list_reserves_only_what_its_items_fill() {
    let def = Definition::parse(
        r#"{ "name": "t", "files": ["t.bin"], "jsonFormat": "t/1",
             "fields": [ { "name": "xs", "type": "list", "count": "u32", "item": { "type": "u32" } } ] }"#,
        Source::Builtin,
    )
    .unwrap();
    // A count as large as the bytes left (so not refused as a misread), of four-byte items: a quarter of them read
    // before the bytes run out.
    let n: usize = 4 << 20;
    let mut file = (n as u32).to_le_bytes().to_vec();
    file.resize(4 + n, 0);
    let (res, peak, _) = watch(|| decode(&def, &file));
    assert!(res.is_err());
    let whole = n * std::mem::size_of::<serde_json::Value>();
    assert!(peak < whole / 2, "reserved {peak} bytes: the count's {whole} up front");
    // Control: a list that really holds its items decodes them all.
    let mut file = 3u32.to_le_bytes().to_vec();
    file.extend([7u32, 8, 9].iter().flat_map(|v| v.to_le_bytes()));
    assert_eq!(decode(&def, &file).unwrap().value["xs"], serde_json::json!([7, 8, 9]));
}

/// "WTG!" and `words`.
fn wtg_head(words: &[u32]) -> Vec<u8> {
    [b"WTG!".to_vec(), words.iter().flat_map(|w| w.to_le_bytes()).collect()].concat()
}

fn parse_wtg(file: &[u8]) -> (w3proj::Result<wtg::TriggerFile>, usize, usize) {
    let data = TriggerData::parse("[TriggerActions]\nDoNothing=0,nothing\n");
    watch(|| wtg::parse(file, &data))
}

/// Each list of a .wtg in turn claims as many items as the file has bytes and its first item can't be read (a string
/// without an end): nothing is reserved for the items claimed.
#[test]
fn a_wtg_count_reserves_nothing_for_items_that_never_come() {
    const N: usize = 1 << 20;
    let n = N as u32;
    let reforged = |rest: &[u32]| wtg_head(&[&[0x8000_0004, 7][..], &[0; 16], &[0], rest].concat());
    // A trigger up to its list of actions, after its count: no name, no description, seven words.
    let trigger = |v7: bool| {
        let words: &[u32] = if v7 { &[0, 1, 0, 0, 0, 0, n] } else { &[1, 0, 0, 0, 0, n] };
        [vec![0, 0], words.iter().flat_map(|w| w.to_le_bytes()).collect()].concat()
    };
    for (what, head) in [
        ("categories", wtg_head(&[7, n])),
        ("variables", wtg_head(&[7, 0, 0, n])),
        ("triggers", wtg_head(&[7, 0, 0, 0, n])),
        ("actions", [wtg_head(&[7, 0, 0, 0, 1]), trigger(true)].concat()),
        ("version 4 actions", [wtg_head(&[4, 0, 0, 0, 1]), trigger(false)].concat()),
        ("Reforged variables", reforged(&[n])),
        ("Reforged items", reforged(&[0, n, 4, 0])),
    ] {
        let mut file = head;
        file.resize(file.len() + N, b'x');
        let (res, largest, held) = parse_wtg(&file);
        let e = res.expect_err(what).to_string();
        assert!(e.contains("unterminated string"), "{what}: {e}: the first item was never read");
        assert!(largest < 4096 && held < 4096, "{what}: {largest} bytes at once, {held} held, for {N} items claimed and none read");
    }
}

/// The smallest items there are, as many as the bytes hold, and a count of more: memory grows with what is read.
#[test]
fn a_wtgs_memory_follows_the_bytes_read() {
    // Zeros read as categories of nine bytes (id, no name, no comment).
    const SMALLEST: usize = 9;
    let room = |bytes: usize| 4 * bytes.div_ceil(SMALLEST) * std::mem::size_of::<Item>();
    let sized = |items: usize, claim: usize| {
        let mut file = wtg_head(&[7, claim as u32]);
        file.resize(file.len() + items * SMALLEST, 0);
        file
    };
    let file = sized(20_000, 20_000 * SMALLEST);
    let (res, _, held) = parse_wtg(&file);
    assert!(res.is_err());
    assert!(held > 20_000 * std::mem::size_of::<Item>(), "control: the items were read ({held} bytes held)");
    assert!(held < room(file.len()), "{held} bytes held for a file of {}", file.len());
    // Control: a file that holds what it claims reads (then its unknown word, no variables, no triggers).
    let mut whole = sized(20_000, 20_000);
    whole.extend([0; 12]);
    assert_eq!(parse_wtg(&whole).0.unwrap().items.len(), 20_000);

    // Actions inside actions, each level claiming as many children as bytes are left: levels must not each reserve
    // for their claim, not even a capped one.
    const DEPTH: usize = 100;
    let mut file = wtg_head(&[7, 0, 0, 0, 1]);
    file.extend([0, 0]);
    file.extend([0u32, 1, 0, 0, 0, 0, 1].iter().flat_map(|w| w.to_le_bytes()));
    for level in 0..DEPTH {
        file.extend(2u32.to_le_bytes());
        if level > 0 {
            file.extend(0u32.to_le_bytes());
        }
        file.extend(b"DoNothing\0");
        file.extend(1u32.to_le_bytes());
        file.extend(8192u32.to_le_bytes());
    }
    file.resize(file.len() + 8192, b'x');
    let (res, _, held) = parse_wtg(&file);
    let e = res.unwrap_err().to_string();
    assert!(e.contains("unterminated string"), "{e}");
    assert!(held < 64 * 1024, "{held} bytes held for {DEPTH} actions");
}
