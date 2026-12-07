//! Sizes an archive claims must not decide how much memory a read takes: a block table entry can
//! claim a 4 GiB file in a 100-byte map, and a compressed sector can decode to far more than the
//! sector holds (a zip bomb). Random damage (`crates/w3proj/tests/robustness.rs`) almost never
//! builds these, so each is crafted here.
//!
//! The test binary's allocator records the largest single allocation per thread and refuses any
//! over 1 GiB, so a regression aborts the run instead of taking the machine's memory.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::io::Write;

use mpq::{flags, Archive, BlockEntry};

struct Watch;

const REFUSE: usize = 1 << 30;

thread_local! {
    static PEAK: Cell<usize> = const { Cell::new(0) };
    static TOTAL: Cell<usize> = const { Cell::new(0) };
}

fn note(size: usize) {
    let _ = PEAK.try_with(|p| p.set(p.get().max(size)));
    let _ = TOTAL.try_with(|t| t.set(t.get() + size));
}

unsafe impl GlobalAlloc for Watch {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        note(layout.size());
        if layout.size() > REFUSE {
            return std::ptr::null_mut();
        }
        unsafe { System.alloc(layout) }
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

/// The largest single allocation `body` made on this thread.
fn peak<T>(body: impl FnOnce() -> T) -> (T, usize) {
    PEAK.with(|p| p.set(0));
    let out = body();
    (out, PEAK.with(|p| p.get()))
}

/// All that `body` allocated on this thread, freed or not: what it copied, at least.
fn total<T>(body: impl FnOnce() -> T) -> (T, usize) {
    TOTAL.with(|t| t.set(0));
    let out = body();
    (out, TOTAL.with(|t| t.get()))
}

/// What a read of a crafted file may reserve at most: real sectors are 4 KiB, and the reader's
/// first reservation is 1 MiB.
const LIMIT: usize = 4 << 20;

/// An archive with an empty hash table whose file data starts at offset 32.
fn archive(sector_shift: u16, payload: &[u8]) -> Archive {
    let mut data = vec![0u8; 32];
    data[..4].copy_from_slice(b"MPQ\x1A");
    data[4..8].copy_from_slice(&32u32.to_le_bytes());
    data[8..12].copy_from_slice(&((32 + payload.len()) as u32).to_le_bytes());
    data[14..16].copy_from_slice(&sector_shift.to_le_bytes());
    data.extend_from_slice(payload);
    Archive::from_bytes(data).unwrap()
}

fn block(payload: &[u8], file_size: u32, flags: u32) -> BlockEntry {
    BlockEntry {
        file_pos: 32,
        compressed_size: payload.len() as u32,
        file_size,
        flags: flags::EXISTS | flags,
    }
}

/// A sectored file of one sector: its offset table, then `sector`.
fn one_sector(sector: &[u8]) -> Vec<u8> {
    let mut out = 8u32.to_le_bytes().to_vec();
    out.extend_from_slice(&(8 + sector.len() as u32).to_le_bytes());
    out.extend_from_slice(sector);
    out
}

fn zlib(data: &[u8]) -> Vec<u8> {
    let mut e = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::best());
    e.write_all(data).unwrap();
    e.finish().unwrap()
}

fn bzip2(data: &[u8]) -> Vec<u8> {
    let mut e = bzip2::write::BzEncoder::new(Vec::new(), bzip2::Compression::best());
    e.write_all(data).unwrap();
    e.finish().unwrap()
}

/// A PKWARE DCL stream of `copies` back-references of 518 bytes each after one zero byte: about
/// 190 times smaller than what it decodes to. Codes are canonical Huffman, written inverted and
/// most significant bit first; plain values are least significant bit first.
fn implode_bomb(copies: usize) -> Vec<u8> {
    struct Bits {
        out: Vec<u8>,
        n: u32,
    }
    impl Bits {
        fn put(&mut self, value: u32, count: u32) {
            for k in 0..count {
                if self.n.is_multiple_of(8) {
                    self.out.push(0);
                }
                if value >> k & 1 != 0 {
                    *self.out.last_mut().unwrap() |= 1 << (self.n % 8);
                }
                self.n += 1;
            }
        }
        /// A Huffman code: `count` bits, most significant first, inverted.
        fn code(&mut self, code: u32, count: u32) {
            for k in (0..count).rev() {
                self.put(!(code >> k) & 1, 1);
            }
        }
    }
    // Uncoded literals, a 4-bit distance dictionary.
    let mut b = Bits { out: vec![0, 4], n: 16 };
    b.put(0, 1);
    b.put(0, 8);
    for _ in 0..copies {
        b.put(1, 1);
        // Length symbol 15 (code 1111111): 264 + 254 extra = 518.
        b.code(0b111_1111, 7);
        b.put(254, 8);
        // Distance symbol 0 (code 00), no extra: distance 1.
        b.code(0b00, 2);
        b.put(0, 4);
    }
    // The end code: length symbol 15 with 255 extra = 519.
    b.put(1, 1);
    b.code(0b111_1111, 7);
    b.put(255, 8);
    b.out
}

#[test]
fn the_implode_stream_builder_decodes_to_what_it_claims() {
    // Control: the bomb below only counts if the stream really expands.
    let stream = implode_bomb(3);
    let sector = 1 + 3 * 518;
    let a = archive(3, &one_sector(&stream));
    let out = a.read_block(&block(&one_sector(&stream), sector as u32, flags::IMPLODE), None).unwrap();
    assert_eq!(out, vec![0u8; sector]);
}

#[test]
fn a_claimed_huge_file_reserves_no_huge_buffer() {
    // 512 MiB sectors (the largest shift the reader accepts) and a 4 GiB file: an offset table of
    // nine entries, each sector empty.
    let table: Vec<u8> = (0..9).flat_map(|_| 36u32.to_le_bytes()).collect();
    let a = archive(20, &table);
    let (res, most) = peak(|| a.read_block(&block(&table, u32::MAX, flags::COMPRESS), None));
    assert!(res.is_err());
    assert!(most <= LIMIT, "reserved {most} bytes for a file of empty sectors");
}

#[test]
fn a_claimed_huge_single_unit_file_reserves_no_huge_buffer() {
    for mask in [0x01u8, 0x02, 0x08, 0x10, 0x40, 0x80, 0x41] {
        let payload = [mask, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
        let a = archive(3, &payload);
        let (_, most) = peak(|| {
            a.read_block(&block(&payload, u32::MAX, flags::COMPRESS | flags::SINGLE_UNIT), None)
        });
        assert!(most <= LIMIT, "mask {mask:#04x}: reserved {most} bytes for 13 bytes of data");
    }
}

/// Reads a 64 KiB file (one sector) whose data decodes to many MiB, as a sectored and a single-unit
/// file. Only data shorter than its sector counts as compressed, so each bomb stays under 64 KiB.
fn assert_bomb_refused(what: &str, sector: &[u8], kind: u32) {
    const FILE: u32 = 64 << 10;
    assert!(sector.len() < FILE as usize, "{what}: the bomb is too big to count as compressed");
    let sectored = one_sector(sector);
    for (payload, flags) in [(sectored, kind), (sector.to_vec(), kind | flags::SINGLE_UNIT)] {
        let a = archive(7, &payload);
        let (res, most) = peak(|| a.read_block(&block(&payload, FILE, flags), None));
        assert!(res.is_err(), "{what} (flags {flags:#x}): a sector that decodes past its size came through");
        assert!(most <= LIMIT, "{what} (flags {flags:#x}): reserved {most} bytes for a {FILE}-byte file");
    }
}

const BOMB: usize = 32 << 20;

#[test]
fn a_zlib_bomb_is_refused_without_decoding_it() {
    let mut sector = vec![0x02];
    sector.extend(zlib(&vec![0u8; BOMB]));
    assert_bomb_refused("zlib", &sector, flags::COMPRESS);
}

#[test]
fn a_bzip2_bomb_is_refused_without_decoding_it() {
    let mut sector = vec![0x10];
    sector.extend(bzip2(&vec![0u8; BOMB]));
    assert_bomb_refused("bzip2", &sector, flags::COMPRESS);
}

/// bzip2 of zlib of 256 MiB of zeros: stages chained, a few hundred bytes in all.
fn chained_bomb() -> Vec<u8> {
    let mut sector = vec![0x12];
    sector.extend(bzip2(&zlib(&vec![0u8; 256 << 20])));
    sector
}

#[test]
fn a_bomb_claiming_4_gib_is_refused_before_it_decodes() {
    let payload = chained_bomb();
    let a = archive(3, &payload);
    let (res, most) = peak(|| a.read_block(&block(&payload, u32::MAX, flags::COMPRESS | flags::SINGLE_UNIT), None));
    assert!(matches!(res, Err(mpq::Error::Limit(_))), "{res:?}");
    assert!(most <= LIMIT, "reserved {most} bytes before refusing");
}

#[test]
fn a_bomb_claiming_its_true_size_is_refused_by_its_ratio() {
    // What it claims is what it decodes to, under 1 GiB: only its ratio gives it away.
    let payload = chained_bomb();
    assert!(payload.len() < 4096, "the bomb is {} bytes: no longer over the ratio", payload.len());
    let a = archive(3, &payload);
    let (res, most) = peak(|| a.read_block(&block(&payload, 256 << 20, flags::COMPRESS | flags::SINGLE_UNIT), None));
    assert!(matches!(res, Err(mpq::Error::Limit(_))), "{:?}", res.map(|b| b.len()));
    assert!(most <= LIMIT, "reserved {most} bytes before refusing");
    // Control: under the ratio, the same kind of stream decodes.
    let mut fine = vec![0x02];
    fine.extend(zlib(&vec![7u8; 1 << 20]));
    let a = archive(3, &fine);
    assert_eq!(a.read_block(&block(&fine, 1 << 20, flags::COMPRESS | flags::SINGLE_UNIT), None).unwrap(), vec![7u8; 1 << 20]);
}

#[test]
fn reads_stop_when_the_archive_decode_budget_is_used_up() {
    let mut payload = vec![0x02];
    payload.extend(zlib(&vec![0u8; 1 << 20]));
    let b = block(&payload, 1 << 20, flags::COMPRESS | flags::SINGLE_UNIT);
    // Many names can point at one block: each read is charged, so they can't decode it without end.
    let a = archive(3, &payload).with_decode_budget((3 << 20) + (1 << 19));
    for _ in 0..3 {
        assert_eq!(a.read_block(&b, None).unwrap().len(), 1 << 20);
    }
    assert!(matches!(a.read_block(&b, None), Err(mpq::Error::Limit(_))));
    assert_eq!(a.decode_budget_left(), 1 << 19, "a refused read takes nothing");
    assert!(a.charge_decoded(1 << 19).is_ok() && a.charge_decoded(1).is_err());
    // The default: 2 GiB, or 64 times the archive when that's more.
    assert_eq!(archive(3, &payload).decode_budget_left(), 2 << 30);
    let big = vec![0u8; 40 << 20];
    assert_eq!(archive(3, &big).decode_budget_left(), (32 + big.len() as u64) * 64);
}

/// A file whose data decodes to less than it claims is refused, not returned cut short (and packed that way).
#[test]
fn a_file_that_decodes_short_is_refused() {
    const FILE: u32 = 4096;
    let half = vec![5u8; FILE as usize / 2];
    let mut z = vec![0x02];
    z.extend(zlib(&half));
    let mut bz = vec![0x10];
    bz.extend(bzip2(&half));
    let implode = implode_bomb(3); // 1 + 3 * 518 bytes
    for (what, sector, kind) in [("zlib", z, flags::COMPRESS), ("bzip2", bz, flags::COMPRESS), ("implode", implode, flags::IMPLODE)] {
        for (payload, flags) in [(one_sector(&sector), kind), (sector.clone(), kind | flags::SINGLE_UNIT)] {
            let a = archive(3, &payload);
            let res = a.read_block(&block(&payload, FILE, flags), None);
            assert!(res.is_err(), "{what} (flags {flags:#x}): {:?} bytes came through for a {FILE}-byte file", res.map(|b| b.len()));
        }
    }
    // Stored, a single unit, shorter than it claims.
    let a = archive(3, &half);
    assert!(a.read_block(&block(&half, FILE, flags::SINGLE_UNIT), None).is_err());
    // Controls: the same data claiming its true size reads.
    assert_eq!(a.read_block(&block(&half, half.len() as u32, flags::SINGLE_UNIT), None).unwrap(), half);
    let mut z = vec![0x02];
    z.extend(zlib(&half));
    let payload = one_sector(&z);
    let a = archive(3, &payload);
    assert_eq!(a.read_block(&block(&payload, half.len() as u32, flags::COMPRESS), None).unwrap(), half);
}

/// The decode budget counts a file's size, not its stored size: many blocks of one byte can each claim the whole
/// archive as their stored data, so a read must not copy and decrypt more of it than the file needs.
#[test]
fn a_small_file_stored_large_costs_its_own_size() {
    const STORED: usize = 2 << 20;
    const FILE: u32 = 10;
    let noise: Vec<u8> = (0..STORED as u32).map(|i| (i.wrapping_mul(0x9e37_79b9) >> 24) as u8).collect();
    let sectored = one_sector(&noise);
    let unit = flags::SINGLE_UNIT;
    for (what, payload, kind) in [
        ("stored unit", &noise, unit),
        ("compressed unit", &noise, unit | flags::COMPRESS),
        ("encrypted unit", &noise, unit | flags::ENCRYPTED),
        ("sector", &sectored, flags::COMPRESS),
    ] {
        let a = archive(3, payload);
        let (res, all) = total(|| a.read_block(&block(payload, FILE, kind), Some("x")));
        let out = res.unwrap_or_else(|e| panic!("{what}: {e}"));
        assert_eq!(out.len(), FILE as usize, "{what}");
        if kind & flags::ENCRYPTED == 0 {
            assert_eq!(out, noise[..FILE as usize], "{what}");
        }
        assert!(all < 4096, "{what}: allocated {all} bytes to read a {FILE}-byte file");
    }
}

/// Reading only what a file needs of its stored data decrypts to the same bytes as decrypting all of it, whatever
/// the two lengths: the cipher works on whole words and leaves a last part of one as it is.
#[test]
fn the_part_read_decrypts_as_the_whole_does() {
    let key = mpq::crypto::file_key("x", 32, 0, false);
    let noise: Vec<u8> = (0..40u32).map(|i| (i.wrapping_mul(0x9e37_79b9) >> 24) as u8).collect();
    for stored in 1..=noise.len() {
        let mut whole = noise[..stored].to_vec();
        mpq::crypto::decrypt_bytes(&mut whole, key);
        for size in 1..=stored {
            let b = block(&noise[..stored], size as u32, flags::SINGLE_UNIT | flags::ENCRYPTED);
            let out = archive(3, &noise[..stored]).read_block(&b, Some("x")).unwrap();
            assert_eq!(out, whole[..size], "{size} bytes of {stored} stored");
        }
    }
}

/// A sector ends where the next one starts, so sectors can't each be the whole block: a table that goes back to
/// start again is refused at that point, and one that doesn't covers the block once at most.
#[test]
fn sectors_cant_each_claim_the_whole_block() {
    const SECTORS: usize = 1000;
    const DATA: usize = 64 << 10;
    let table_len = (SECTORS + 1) * 4;
    let end = (table_len + DATA) as u32;
    let file = (SECTORS * 512) as u32;
    let payload = |at: &dyn Fn(usize) -> u32| {
        let mut p: Vec<u8> = (0..=SECTORS).flat_map(|i| at(i).to_le_bytes()).collect();
        p.resize(end as usize, 0);
        p
    };
    let back_and_forth = payload(&|i| if i % 2 == 0 { 0 } else { end });
    let a = archive(0, &back_and_forth);
    let (res, all) = total(|| a.read_block(&block(&back_and_forth, file, flags::COMPRESS), None));
    assert!(matches!(res, Err(mpq::Error::Corrupt("sector out of bounds"))), "{:?}", res.map(|b| b.len()));
    // The table, the output's first reservation and at most the block once.
    let most = table_len + file as usize + 2 * end as usize;
    assert!(all < most, "allocated {all} bytes for a block of {end}");
    // Control: untidy but in order (a gap before the first sector, each stored larger than it is), a block reads.
    let big = payload(&|i| (table_len + 4 + i * 520) as u32);
    assert_eq!(archive(0, &big).read_block(&block(&big, 100 * 512, flags::COMPRESS), None).unwrap(), vec![0; 100 * 512]);
}

#[test]
fn a_pkware_bomb_is_refused_without_decoding_it() {
    // About 11 MiB: PKWARE expands far less than zlib.
    let stream = implode_bomb(21_000);
    assert_bomb_refused("implode", &stream, flags::IMPLODE);
    let mut sector = vec![0x08];
    sector.extend(&stream);
    assert_bomb_refused("pkware", &sector, flags::COMPRESS);
}

/// A damaged header's sector size goes into the next pack (verify packs what it read): a shift of 20 claims 512 MiB
/// sectors, and writing a 100-byte file then mustn't reserve one. (The hostile rounds' verify met it: one such map
/// held 512 MiB per pack thread, 7.5 GB on 16 threads.)
#[test]
fn a_huge_sector_size_reserves_no_more_than_the_file_needs() {
    // One file, no listfile: the encoding runs on this thread, where the allocator sees it.
    let options = mpq::WriteOptions { sector_size_shift: 20, listfile: false, attributes: false, ..mpq::WriteOptions::default() };
    let data: Vec<u8> = (0..100u8).map(|i| i % 7).collect();
    let mut b = mpq::ArchiveBuilder::new(options);
    b.add("war3map.j", data.clone());
    let (bytes, most) = peak(|| b.write(b"HM3W").unwrap());
    assert!(most < LIMIT, "writing a 100-byte file with 512 MiB sectors reserved {most} bytes at once");
    // Control: it round-trips, compressed.
    let a = Archive::from_bytes(bytes).unwrap();
    assert_eq!(a.read("war3map.j").unwrap(), data);
}
