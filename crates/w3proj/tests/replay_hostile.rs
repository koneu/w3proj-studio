//! Replays come from strangers (a download, a tournament's archive): `replay::parse` reads hostile bytes. Every file
//! here is made up by `replay::write`, so the tests run without a game and commit no player's name.
//!
//! - cut at every block boundary, and at every byte of a small replay: refused, never a panic or a half-read;
//! - wrong sizes in the header and the blocks: refused;
//! - a decompression bomb (a block that inflates past its stated size, a size past the cap, more blocks than the data
//!   size needs): refused without inflating it;
//! - seeded damage of the data inside valid blocks (checksums made again, so the damage reaches the records): never a
//!   panic, and what is read stays within the data (`W3PROJ_ROBUSTNESS_ROUNDS` rounds, default 200);
//! - the conversion (`set_map_path`) on the same: cut files, settings cut off, fields past the data, a map path longer
//!   than a block, seeded damage of the lead-in: refused or written, never a panic, its output read exactly when its
//!   input is.

use std::panic::{catch_unwind, AssertUnwindSafe};

use w3proj::replay::write::{block, deflate_flushed, encode_settings, game_start, header_for, point_order, replay, sample, time_slot, Slot};
use w3proj::replay::{parse, set_map_path, ReplayError, CHECKED_VERSION, MAX_MAP_PATH};

const MAP: &str = "Maps/Test/WorldEditTestMap.w3x";

fn u32_at(b: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(b[at..at + 4].try_into().unwrap())
}

/// A replay of several blocks: many orders.
fn long_replay() -> Vec<u8> {
    let mut d = game_start(MAP, &[Slot { id: 1, name: "A", team: 0, color: 0, race: 1, computer: false }]);
    for i in 0..600 {
        d.extend(time_slot(100, &[(1, point_order(0x000D_0012, i as f32, -(i as f32), None))]));
    }
    replay(CHECKED_VERSION, 7003, 60_000, &d)
}

/// The offsets where each block starts, and the file's end.
fn block_starts(b: &[u8]) -> Vec<usize> {
    let mut at = 68;
    let mut out = vec![at];
    for _ in 0..u32_at(b, 0x2c) {
        at += 12 + u32_at(b, at) as usize;
        out.push(at);
    }
    out
}

fn refused(b: &[u8]) -> bool {
    matches!(parse(b), Err(ReplayError::Format(_)))
}

#[test]
fn cut_at_every_block_boundary_is_refused() {
    let b = long_replay();
    let starts = block_starts(&b);
    assert!(starts.len() > 3, "the replay spans several blocks: {starts:?}");
    assert_eq!(*starts.last().unwrap(), b.len());
    // Control: whole, it reads.
    assert_eq!(parse(&b).unwrap().orders.len(), 600);
    for &at in &starts[..starts.len() - 1] {
        for cut in [at, at + 6, at + 12, at + 13] {
            let e = parse(&b[..cut]).unwrap_err();
            assert!(e.to_string().contains("cut off"), "cut at {cut}: {e}");
        }
    }
}

#[test]
fn cut_at_every_byte_never_panics_and_is_refused() {
    let b = sample(MAP);
    for cut in 0..b.len() {
        let r = catch_unwind(|| parse(&b[..cut]));
        assert!(matches!(r, Ok(Err(_))), "cut at {cut} of {}: {:?}", b.len(), r.map(|x| x.map(|_| ())));
    }
}

fn crc(b: &[u8]) -> u32 {
    let mut c = flate2::Crc::new();
    c.update(b);
    c.sum()
}

/// The header's checksum made again, so a changed field reaches the parser's size checks.
fn fix_header(b: &mut [u8]) {
    b[64..68].fill(0);
    let c = crc(&b[..68]);
    b[64..68].copy_from_slice(&c.to_le_bytes());
}

/// The checksum of the block at `at` made again for what its header now states (when its bytes are in the file).
fn fix_block(b: &mut [u8], at: usize) {
    let csize = u32_at(b, at) as usize;
    let Some(body) = b.get(at + 12..at + 12 + csize).map(|s| s.to_vec()) else { return };
    let fold = |x: u32| (x ^ (x >> 16)) & 0xffff;
    b[at + 8..at + 12].fill(0);
    let check = fold(crc(&b[at..at + 12])) | (fold(crc(&body)) << 16);
    b[at + 8..at + 12].copy_from_slice(&check.to_le_bytes());
}

#[test]
fn wrong_sizes_are_refused() {
    let b = long_replay();
    let first = 68;
    let set = |b: &mut Vec<u8>, at: usize, v: u32| b[at..at + 4].copy_from_slice(&v.to_le_bytes());
    // Each change, with the checksums made again: refused by the size checks, not just the checksums.
    type Change = Box<dyn Fn(&mut Vec<u8>)>;
    let tests: Vec<(&str, Change)> = vec![
        ("header size", Box::new(move |b| set(b, 0x1c, 0x40))),
        ("data size past the blocks", Box::new(move |b| set(b, 0x28, u32_at(b, 0x28) + 9000))),
        ("data size past the cap", Box::new(move |b| set(b, 0x28, u32::MAX))),
        ("block count past the file", Box::new(move |b| set(b, 0x2c, u32::MAX))),
        ("block count one more", Box::new(move |b| set(b, 0x2c, u32_at(b, 0x2c) + 1))),
        ("block count one fewer", Box::new(move |b| set(b, 0x2c, u32_at(b, 0x2c) - 1))),
        ("compressed size past the file", Box::new(move |b| set(b, first, u32::MAX))),
        ("compressed size one short", Box::new(move |b| { set(b, first, u32_at(b, first) - 1); fix_block(b, first) })),
        ("decoded size one more", Box::new(move |b| { set(b, first + 4, 8193); fix_block(b, first) })),
        ("decoded size one less", Box::new(move |b| { set(b, first + 4, 8191); fix_block(b, first) })),
        ("bytes after the last block", Box::new(|b| b.extend_from_slice(&[0; 5]))),
    ];
    for (what, change) in tests {
        let mut d = b.clone();
        change(&mut d);
        fix_header(&mut d);
        let r = catch_unwind(AssertUnwindSafe(|| parse(&d)));
        assert!(matches!(r, Ok(Err(ReplayError::Format(ref e))) if !e.contains("checksum")), "{what}: {:?}", r.map(|x| x.map(|_| ())));
    }
    // Control: the fix-ups alone leave a replay that reads.
    let mut d = b.clone();
    fix_block(&mut d, first);
    fix_header(&mut d);
    assert!(parse(&d).is_ok());
    // And without them a changed byte is caught by the checksums.
    for at in [0x3a, first + 40] {
        let mut d = b.clone();
        d[at] ^= 0x10;
        assert!(parse(&d).unwrap_err().to_string().contains("checksum"), "byte {at}");
    }
}

/// Blocks made by hand (with valid checksums) after `data`'s header: each (stated size, bytes inflated).
fn handmade(data_size: u32, blocks: &[(u32, Vec<u8>)]) -> Vec<u8> {
    let mut body = Vec::new();
    for (stated, inflated) in blocks {
        body.extend(block_with_size(inflated, *stated));
    }
    header_for(CHECKED_VERSION, 7003, 1000, data_size, blocks.len() as u32, &body)
}

/// A block (as `replay::write::block`) whose stated size may not be its data's, its checksum right for what it states.
fn block_with_size(data: &[u8], stated: u32) -> Vec<u8> {
    let compressed = deflate_flushed(data);
    if stated as usize == data.len() {
        return block(data, &compressed);
    }
    let mut head = Vec::new();
    head.extend_from_slice(&(compressed.len() as u32).to_le_bytes());
    head.extend_from_slice(&stated.to_le_bytes());
    head.extend_from_slice(&[0; 4]);
    let fold = |x: u32| (x ^ (x >> 16)) & 0xffff;
    let crc = |b: &[u8]| {
        let mut c = flate2::Crc::new();
        c.update(b);
        c.sum()
    };
    let check = fold(crc(&head)) | (fold(crc(&compressed)) << 16);
    head[8..12].copy_from_slice(&check.to_le_bytes());
    head.extend(compressed);
    head
}

#[test]
fn a_decompression_bomb_is_refused() {
    let start = game_start(MAP, &[Slot { id: 1, name: "A", team: 0, color: 0, race: 1, computer: false }]);
    let mut first = start.clone();
    first.resize(8192, 0);
    // Control: the hand-made block reads when its size is right.
    assert!(parse(&handmade(start.len() as u32, &[(8192, first.clone())])).is_ok());
    // 16 MiB of zeros (16 KiB compressed) in a block that says 8 KiB.
    let bomb = vec![0u8; 16 << 20];
    let e = parse(&handmade(8192 * 2, &[(8192, first.clone()), (8192, bomb.clone())])).unwrap_err();
    assert!(e.to_string().contains("more than"), "{e}");
    // A block that says it is past the cap.
    let e = parse(&handmade(8192 * 2, &[(8192, first.clone()), (16 << 20, bomb)])).unwrap_err();
    assert!(e.to_string().contains("more than"), "{e}");
    // Many blocks that each say 8 KiB, past the data size: refused at the first block the data doesn't need.
    let zeros = vec![0u8; 8192];
    let many: Vec<(u32, Vec<u8>)> = std::iter::once((8192, first)).chain((0..200).map(|_| (8192, zeros.clone()))).collect();
    let e = parse(&handmade(8192, &many)).unwrap_err();
    assert!(e.to_string().contains("more blocks than"), "{e}");
}

/// A small generator with a fixed seed: the same damage on every run and machine.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n.max(1) as u64) as usize
    }
}

#[test]
fn damaged_records_inside_valid_blocks_never_panic() {
    let rounds: u64 = std::env::var("W3PROJ_ROBUSTNESS_ROUNDS").ok().and_then(|v| v.parse().ok()).unwrap_or(200);
    // The sample's data: the game start and its records, before compression.
    let mut d = game_start(MAP, &[Slot { id: 1, name: "Alice", team: 0, color: 0, race: 1, computer: false }, Slot { id: 2, name: "Bob", team: 1, color: 1, race: 2, computer: false }]);
    for i in 0..60 {
        d.extend(time_slot(250, &[(1 + (i % 2) as u8, point_order(0x000D_000F, i as f32, 3.0, if i % 3 == 0 { Some(Some(7)) } else { None }))]));
    }
    // Control: undamaged, it reads whole.
    let whole = parse(&replay(CHECKED_VERSION, 7003, 15_000, &d)).unwrap();
    assert_eq!((whole.orders.len(), whole.coverage.unparsed_bytes), (60, 0));
    let (mut accepted, mut refused_n) = (0, 0);
    for seed in 0..rounds {
        let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
        let mut b = d.clone();
        for _ in 0..1 + rng.below(4) {
            let at = rng.below(b.len());
            match rng.below(5) {
                0 => b[at] ^= 1 << rng.below(8),
                1 => b[at] = rng.next() as u8,
                2 => {
                    let end = (at + 2).min(b.len());
                    b[at..end].fill(0xff);
                }
                3 => b.truncate(at.max(1)),
                _ => {
                    let n = rng.below(16).min(b.len() - at);
                    let part = b[at..at + n].to_vec();
                    b.splice(at..at, part);
                }
            }
        }
        let file = replay(CHECKED_VERSION, 7003, 15_000, &b);
        match catch_unwind(|| parse(&file)) {
            Err(_) => panic!("seed {seed}: the parser panicked"),
            Ok(Ok(r)) => {
                accepted += 1;
                assert!(r.coverage.parsed_bytes <= r.coverage.data_bytes, "seed {seed}");
                assert!(r.coverage.data_bytes <= b.len(), "seed {seed}");
            }
            Ok(Err(_)) => refused_n += 1,
        }
    }
    eprintln!("{rounds} damaged replays: {accepted} read, {refused_n} refused");
    assert!(rounds < 20 || accepted > 0, "damage that leaves the game start alone still reads");
}

/// `set_map_path` reads the same hostile bytes as `parse`, and writes: it never panics, refuses what `parse` refuses
/// before the settings, and what it writes reads exactly when its input does.
fn converts_like_it_reads(b: &[u8], what: &str) -> Option<Vec<u8>> {
    let r = catch_unwind(AssertUnwindSafe(|| set_map_path(b, "maps\\x.w3x")));
    match r {
        Err(_) => panic!("{what}: set_map_path panicked"),
        Ok(Err(_)) => None,
        Ok(Ok(out)) => {
            assert_eq!(parse(&out).is_ok(), parse(b).is_ok(), "{what}: the output reads exactly when the input does");
            Some(out)
        }
    }
}

#[test]
fn converting_a_cut_replay_is_refused_at_every_byte() {
    let b = sample(MAP);
    // Control: whole, it converts.
    assert_eq!(parse(&converts_like_it_reads(&b, "whole").unwrap()).unwrap().map_path, "maps\\x.w3x");
    for cut in 0..b.len() {
        assert!(converts_like_it_reads(&b[..cut], &format!("cut at {cut}")).is_none(), "cut at {cut} converted");
    }
}

/// Data whose start is made by hand: the host record and the game's name, then `rest` (the encoded settings and on).
fn lead(extra: u8, rest: &[u8]) -> Vec<u8> {
    let mut d = vec![0x10, 1, 0, 0, 0x00, 1, b'A', 0, extra];
    d.extend(std::iter::repeat_n(0, extra.min(2) as usize));
    d.extend_from_slice(b"G\0\0");
    d.extend_from_slice(rest);
    d
}

#[test]
fn settings_cut_off_or_fields_past_the_data_are_refused() {
    let path_and_on = |settings: &[u8]| {
        let mut r = encode_settings(settings);
        r.push(0);
        r
    };
    let head = [2u8, 0x48, 6, 0, 0, 0x34, 0, 0x34, 0, 0xff, 0xff, 0xff, 0xff];
    let mut good = head.to_vec();
    good.extend_from_slice(b"Maps/x.w3x\0Tester\0");
    // Control: a whole lead-in converts (the rest of the replay missing: refused by parse after it, so not read).
    converts_like_it_reads(&replay(CHECKED_VERSION, 7003, 1, &lead(0, &path_and_on(&good))), "control").expect("the control converts");
    let cases: Vec<(&str, Vec<u8>)> = vec![
        ("settings shorter than their head", lead(0, &path_and_on(&head[..10]))),
        ("a map path with no end", lead(0, &path_and_on(&[&head[..], b"Maps/x.w3x"].concat()))),
        ("settings with no end", lead(0, &encode_settings(&good))),
        ("the host's extra bytes past the data", lead(200, &[])),
        ("no game name's end", vec![0x10, 1, 0, 0, 0x00, 1, b'A', 0, 0, b'G']),
        ("not the host's record first", vec![0x10, 1, 0, 0, 0x16, 1, b'A', 0, 0]),
    ];
    for (what, data) in cases {
        let b = replay(CHECKED_VERSION, 7003, 1, &data);
        let e = catch_unwind(AssertUnwindSafe(|| set_map_path(&b, "maps\\x.w3x"))).unwrap_or_else(|_| panic!("{what}: panicked"));
        assert!(matches!(e, Err(ReplayError::Format(_))), "{what}: {:?}", e.map(|v| v.len()));
    }
}

#[test]
fn a_map_path_longer_than_a_block_converts_both_ways() {
    // The game's name long enough that the settings start in one block and end in the next, around a path longer
    // than a block.
    let mut d = game_start(&format!("Maps/{}.w3x", "p".repeat(9000)), &[Slot { id: 1, name: "A", team: 0, color: 0, race: 1, computer: false }]);
    let at = d.windows(10).position(|w| w == b"Test Game\0").unwrap();
    d.splice(at..at + 9, std::iter::repeat_n(b'g', 6000));
    d.extend(time_slot(100, &[(1, point_order(0x000D_0012, 1.0, 2.0, None))]));
    let b = replay(CHECKED_VERSION, 7003, 1000, &d);
    let r = parse(&b).unwrap();
    assert_eq!((r.map_path.len(), r.orders.len(), r.coverage.unparsed_bytes), (9009, 1, 0));
    assert!(u32_at(&b, 0x2c) >= 3, "the start spans blocks");
    let short = converts_like_it_reads(&b, "long path").unwrap();
    let s = parse(&short).unwrap();
    assert_eq!((s.map_path.as_str(), s.game_name.len(), s.orders.len()), ("maps\\x.w3x", 6000, 1));
    assert!(u32_at(&short, 0x2c) < u32_at(&b, 0x2c), "one block fewer");
    let back = set_map_path(&short, &r.map_path);
    assert!(back.is_err(), "a path past MAX_MAP_PATH isn't written");
    let longest = format!("Maps/{}", "q".repeat(MAX_MAP_PATH - 5));
    assert_eq!(parse(&set_map_path(&short, &longest).unwrap()).unwrap().map_path, longest);
}

#[test]
fn converting_damaged_records_never_panics() {
    let rounds: u64 = std::env::var("W3PROJ_ROBUSTNESS_ROUNDS").ok().and_then(|v| v.parse().ok()).unwrap_or(200);
    let mut d = game_start(MAP, &[Slot { id: 1, name: "Alice", team: 0, color: 0, race: 1, computer: false }]);
    for i in 0..30 {
        d.extend(time_slot(250, &[(1, point_order(0x000D_000F, i as f32, 3.0, None))]));
    }
    let (mut converted, mut refused_n) = (0, 0);
    for seed in 0..rounds {
        let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
        let mut b = d.clone();
        // The damage in the lead-in and the settings (the first 80 bytes), where the conversion reads.
        for _ in 0..1 + rng.below(3) {
            let at = rng.below(80.min(b.len()));
            match rng.below(3) {
                0 => b[at] ^= 1 << rng.below(8),
                1 => b[at] = rng.next() as u8,
                _ => {
                    b.remove(at);
                }
            }
        }
        match converts_like_it_reads(&replay(CHECKED_VERSION, 7003, 15_000, &b), &format!("seed {seed}")) {
            Some(_) => converted += 1,
            None => refused_n += 1,
        }
    }
    eprintln!("{rounds} damaged lead-ins: {converted} converted, {refused_n} refused");
    assert!(rounds < 20 || (converted > 0 && refused_n > 0), "both kinds of outcome seen");
}

#[test]
fn damage_to_the_file_itself_is_caught_by_its_checksums() {
    let b = sample(MAP);
    for at in (68..b.len()).step_by(7) {
        let mut d = b.clone();
        d[at] ^= 0x01;
        assert!(refused(&d), "a flipped bit at byte {at} was read");
    }
}
