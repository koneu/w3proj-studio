//! A list's count comes from the file: the format engine may hold it to the bytes left, but each item is a JSON value
//! many times a byte's size, so reserving the whole count up front lets a file ask for far more memory than it holds.
//! The test binary's allocator records the largest single allocation.

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering};

use w3proj::format::{decode, Definition, Source};

struct Watch;

static PEAK: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for Watch {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        PEAK.fetch_max(layout.size(), Ordering::Relaxed);
        unsafe { System.alloc(layout) }
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        unsafe { System.dealloc(ptr, layout) }
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        PEAK.fetch_max(new_size, Ordering::Relaxed);
        unsafe { System.realloc(ptr, layout, new_size) }
    }
}

#[global_allocator]
static ALLOC: Watch = Watch;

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
    PEAK.store(0, Ordering::Relaxed);
    assert!(decode(&def, &file).is_err());
    let peak = PEAK.load(Ordering::Relaxed);
    let whole = n * std::mem::size_of::<serde_json::Value>();
    assert!(peak < whole / 2, "reserved {peak} bytes: the count's {whole} up front");
    // Control: a list that really holds its items decodes them all.
    let mut file = 3u32.to_le_bytes().to_vec();
    file.extend([7u32, 8, 9].iter().flat_map(|v| v.to_le_bytes()));
    assert_eq!(decode(&def, &file).unwrap().value["xs"], serde_json::json!([7, 8, 9]));
}
