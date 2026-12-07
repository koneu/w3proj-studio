//! A crafted map can point many names at one block, or have a block claim 4 GiB: unpacking reads such a block once,
//! charges every copy to the archive's decode budget, and reports what it refuses as an error of that file, while the
//! map's other files still come out.

use std::io::Write;

use mpq::crypto::{self, HASH_FILE_KEY, HASH_NAME_A, HASH_NAME_B, HASH_TABLE_OFFSET};
use mpq::{flags, Archive};
use w3proj::codec::Registry;

struct Block {
    data: Vec<u8>,
    file_size: u32,
    flags: u32,
}

/// An MPQ v1 archive of `blocks` (data from offset 32 on) and `names` pointing at them by index.
fn craft(blocks: &[Block], names: &[(String, u32)]) -> Vec<u8> {
    let mut out = vec![0u8; 32];
    let mut rows = Vec::new();
    for b in blocks {
        rows.push([out.len() as u32, b.data.len() as u32, b.file_size, flags::EXISTS | b.flags]);
        out.extend_from_slice(&b.data);
    }
    let size = (names.len() * 2).next_power_of_two().max(16);
    let mut hash = vec![[u32::MAX; 4]; size];
    for (name, block) in names {
        let mut i = crypto::hash_string(name, HASH_TABLE_OFFSET) as usize % size;
        while hash[i][3] != u32::MAX {
            i = (i + 1) % size;
        }
        hash[i] = [crypto::hash_string(name, HASH_NAME_A), crypto::hash_string(name, HASH_NAME_B), 0, *block];
    }
    let mut table = |rows: &[[u32; 4]], key: &str| {
        let pos = out.len() as u32;
        let mut words: Vec<u32> = rows.iter().flatten().copied().collect();
        crypto::encrypt(&mut words, crypto::hash_string(key, HASH_FILE_KEY));
        out.extend(words.iter().flat_map(|w| w.to_le_bytes()));
        pos
    };
    let hash_pos = table(&hash, "(hash table)");
    let block_pos = table(&rows, "(block table)");
    let total = out.len() as u32;
    out[..4].copy_from_slice(b"MPQ\x1A");
    for (at, v) in [(4, 32), (8, total), (16, hash_pos), (20, block_pos), (24, size as u32), (28, rows.len() as u32)] {
        out[at..at + 4].copy_from_slice(&v.to_le_bytes());
    }
    out[14..16].copy_from_slice(&3u16.to_le_bytes());
    out
}

fn zeros_zlib(n: usize) -> Vec<u8> {
    let mut e = flate2::write::ZlibEncoder::new(vec![0x02], flate2::Compression::best());
    e.write_all(&vec![0u8; n]).unwrap();
    e.finish().unwrap()
}

fn stored(text: &str) -> Block {
    Block { data: text.as_bytes().to_vec(), file_size: text.len() as u32, flags: flags::SINGLE_UNIT }
}

const MIB: usize = 1 << 20;

#[test]
fn many_names_on_one_block_decode_it_once_and_copies_are_charged() {
    const N: usize = 40;
    let bombs: Vec<String> = (0..N).map(|i| format!("war3mapImported\\bomb{i:02}.bin")).collect();
    let list = bombs.join("\r\n") + "\r\nreadme.txt\r\n";
    let blocks = [
        Block { data: zeros_zlib(8 * MIB), file_size: (8 * MIB) as u32, flags: flags::COMPRESS | flags::SINGLE_UNIT },
        stored(&list),
        stored("still here"),
    ];
    let mut names: Vec<(String, u32)> = bombs.iter().map(|n| (n.clone(), 0)).collect();
    names.push(("(listfile)".into(), 1));
    names.push(("readme.txt".into(), 2));
    let bytes = craft(&blocks, &names);

    // Two listed names and one unlisted, the default budget: the name scan reads the block once (not once per name and
    // again for the unnamed slot), the final pass takes the scan's bytes (no second decode) and copies them twice.
    let hidden = ("hidden.bin".to_string(), 0);
    let three = [names[0].clone(), names[1].clone(), hidden, names[N].clone(), names[N + 1].clone()];
    let three = Archive::from_bytes(craft(&blocks, &three)).unwrap();
    let before = three.decode_budget_left();
    let ex = w3proj::project::extract(&three, &Registry::default());
    assert!(ex.report.errors.is_empty(), "{:?}", ex.report.errors);
    assert_eq!(ex.files.values().chain(ex.unnamed.values()).filter(|b| b.len() == 8 * MIB).count(), 3);
    let used = before - three.decode_budget_left();
    let small = (list.len() + "still here".len()) as u64;
    assert!(used >= (24 * MIB) as u64 && used <= (24 * MIB) as u64 + 8 * small, "decoded {used} bytes for three names on an 8 MiB block");

    // Forty names, a budget of 40 MiB: the copies stop at the budget, each refused one is that file's error.
    let a = Archive::from_bytes(bytes).unwrap().with_decode_budget((40 * MIB) as u64);
    let ex = w3proj::project::extract(&a, &Registry::default());
    let kept = ex.files.values().filter(|b| b.len() == 8 * MIB).count();
    assert_eq!(kept, 4, "the first read and three copies fit in 40 MiB (with the list read before them)");
    assert_eq!(ex.report.errors.len(), N - kept, "{:?}", ex.report.errors);
    assert!(ex.report.errors.iter().all(|(_, e)| e.contains("budget")), "{:?}", ex.report.errors);
    assert_eq!(ex.files.get("readme.txt").map(|b| &b[..]), Some(&b"still here"[..]), "the map's other files come out");
}

#[test]
fn a_block_claiming_4_gib_is_that_files_error() {
    let blocks = [
        Block { data: zeros_zlib(64 * MIB), file_size: u32::MAX, flags: flags::COMPRESS | flags::SINGLE_UNIT },
        stored("war3mapImported\\bomb.bin\r\nreadme.txt\r\n"),
        stored("still here"),
    ];
    let names = [("war3mapImported\\bomb.bin".to_string(), 0), ("(listfile)".into(), 1), ("readme.txt".into(), 2)];
    let a = Archive::from_bytes(craft(&blocks, &names)).unwrap();
    let ex = w3proj::project::extract(&a, &Registry::default());
    assert_eq!(ex.report.errors.len(), 1, "{:?}", ex.report.errors);
    assert!(ex.report.errors[0].0.contains("bomb.bin") && ex.report.errors[0].1.contains("1 GiB"), "{:?}", ex.report.errors);
    assert_eq!(ex.files.get("readme.txt").map(|b| &b[..]), Some(&b"still here"[..]));
}

const CHAPTERS: usize = 6;

/// A campaign of `CHAPTERS` chapter maps, each holding a file that decodes to 8 MiB. `hidden`: with a file no list
/// names, so the name scan looks into the chapters too.
fn campaign(hidden: bool) -> Vec<u8> {
    let big = Block { data: zeros_zlib(8 * MIB), file_size: (8 * MIB) as u32, flags: flags::COMPRESS | flags::SINGLE_UNIT };
    let chapter = craft(&[big, stored("big.bin\r\n")], &[("big.bin".into(), 0), ("(listfile)".into(), 1)]);
    let mut names: Vec<(String, u32)> = (0..CHAPTERS).map(|i| (format!("Chapter{i}.w3x"), i as u32)).collect();
    names.push(("war3campaign.w3f".into(), CHAPTERS as u32));
    let list: String = names.iter().map(|(n, _)| format!("{n}\r\n")).collect();
    let mut blocks: Vec<Block> =
        (0..CHAPTERS).map(|_| Block { file_size: chapter.len() as u32, data: chapter.clone(), flags: flags::SINGLE_UNIT }).collect();
    blocks.extend([stored("no real one"), stored(&list)]);
    names.push(("(listfile)".into(), CHAPTERS as u32 + 1));
    if hidden {
        blocks.push(stored("nobody names me"));
        names.push(("hidden.bin".into(), CHAPTERS as u32 + 2));
    }
    craft(&blocks, &names)
}

#[test]
fn a_campaigns_chapters_share_its_decode_budget() {
    let bytes = campaign(false);
    // Control: the default budget unpacks every chapter.
    let ex = w3proj::project::extract(&Archive::from_bytes(bytes.clone()).unwrap(), &Registry::default());
    assert_eq!(ex.nested.len(), CHAPTERS, "{:?}", ex.report.files);
    assert!(ex.nested.values().all(|c| c.files["big.bin"].len() == 8 * MIB));

    // 28 MiB: three chapters' files fit. The others stay map files of the campaign, whole, and say why.
    let a = Archive::from_bytes(bytes).unwrap().with_decode_budget((28 * MIB) as u64);
    let ex = w3proj::project::extract(&a, &Registry::default());
    assert!(ex.report.errors.is_empty(), "{:?}", ex.report.errors);
    assert_eq!(ex.nested.len(), 3, "{:?}", ex.nested.keys());
    for name in (0..CHAPTERS).map(|i| format!("Chapter{i}.w3x")).filter(|n| !ex.nested.contains_key(n)) {
        assert_eq!(ex.files.get(&name), a.read(&name).ok().as_ref(), "{name} is kept as it was");
        let note = ex.report.files.iter().find(|f| f.archive_name == name).and_then(|f| f.note.clone()).unwrap_or_default();
        assert!(note.contains("kept packed") && note.contains("budget"), "{name}: {note}");
    }
}

#[test]
fn the_name_scan_of_chapters_is_charged_to_the_campaign() {
    let bytes = campaign(true);
    let a = Archive::from_bytes(bytes.clone()).unwrap();
    let before = a.decode_budget_left();
    let ex = w3proj::project::extract(&a, &Registry::default());
    assert_eq!((ex.nested.len(), ex.report.unnamed.len()), (CHAPTERS, 1), "{:?}", ex.report.errors);
    let used = before - a.decode_budget_left();
    let chapters = (CHAPTERS * 8 * MIB) as u64;
    assert!(used >= chapters && used < chapters + MIB as u64, "charged {used} bytes for a scan that decodes {chapters}");

    // 60 MiB: the scan takes 48 of them, so one chapter's 8 MiB are left for unpacking, not a new budget for each.
    let a = Archive::from_bytes(bytes).unwrap().with_decode_budget((60 * MIB) as u64);
    let ex = w3proj::project::extract(&a, &Registry::default());
    assert_eq!(ex.nested.len(), 1, "{:?}", ex.nested.keys());
    assert_eq!(ex.files.keys().filter(|k| k.ends_with(".w3x")).count(), CHAPTERS - 1);
}

#[test]
fn names_asked_for_later_reuse_what_the_first_scan_decoded() {
    let blocks = [
        Block { data: zeros_zlib(8 * MIB), file_size: (8 * MIB) as u32, flags: flags::COMPRESS | flags::SINGLE_UNIT },
        stored("readme.txt\r\n"),
        stored("still here"),
    ];
    let names = [("war3mapImported\\hidden.bin".to_string(), 0), ("(listfile)".into(), 1), ("readme.txt".into(), 2)];
    let a = Archive::from_bytes(craft(&blocks, &names)).unwrap();
    let before = a.decode_budget_left();
    let asked = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let counter = asked.clone();
    let more: w3proj::project::NameSource = std::sync::Arc::new(move || {
        counter.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        vec!["war3mapImported\\hidden.bin".to_string()]
    });
    let ex = w3proj::project::extract_more(&a, &Registry::default(), Some(&more));
    assert_eq!(asked.load(std::sync::atomic::Ordering::Relaxed), 1);
    assert!(ex.report.errors.is_empty() && ex.report.unnamed.is_empty(), "{:?} {:?}", ex.report.errors, ex.report.unnamed);
    assert_eq!(ex.files.get("war3mapImported/hidden.bin").map(Vec::len), Some(8 * MIB), "{:?}", ex.files.keys().collect::<Vec<_>>());
    // The unnamed block is decoded once by the first scan; the second scan and the final pass take those bytes.
    let used = before - a.decode_budget_left();
    assert!(used >= (8 * MIB) as u64 && used < (9 * MIB) as u64, "decoded {used} bytes for one 8 MiB file");
}
