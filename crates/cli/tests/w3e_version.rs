//! The w3e version change of the Terrain Settings tab on real maps (corpus tier): every war3map.w3e of the corpus
//! (W3PROJ_CORPUS, default `smoketest_maps` next to the main checkout; campaigns' chapter maps too) turned into the other
//! version and back gives the same bytes. 11 to 12 always works (12's texture word is wider); 12 to 11 works where every
//! corner's texture fits 4 bits, no corner has texture bits and the list has at most 16 ground tiles, and is refused with
//! a reason otherwise. A refusal is checked against the corners, so a wrong one shows.
//!
//! Without the corpus it says so and passes; with `W3PROJ_REQUIRE_CORPUS=1` (the gate's `rustcorpus`) it fails.

mod common;

use std::path::{Path, PathBuf};

use mpq::Archive;

fn corpus() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("W3PROJ_CORPUS") {
        return Some(PathBuf::from(p)).filter(|p| p.is_dir());
    }
    Path::new(env!("CARGO_MANIFEST_DIR")).ancestors().map(|d| d.join("smoketest_maps")).find(|p| p.is_dir())
}

fn is_map(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    n.ends_with(".w3x") || n.ends_with(".w3m") || n.ends_with(".w3n")
}

fn maps(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    let mut entries: Vec<PathBuf> = rd.flatten().map(|e| e.path()).collect();
    entries.sort();
    for p in entries {
        if p.is_dir() {
            maps(&p, out);
        } else if is_map(&p.to_string_lossy()) {
            out.push(p);
        }
    }
}

/// Every war3map.w3e of an archive and of the maps inside it (a campaign's chapters): where it is, its bytes.
fn terrains(a: &Archive, at: &str, out: &mut Vec<(String, Vec<u8>)>) {
    if let Ok(b) = a.read("war3map.w3e") {
        out.push((at.to_string(), b));
    }
    let list = String::from_utf8_lossy(&a.read("(listfile)").unwrap_or_default()).into_owned();
    for name in list.lines().filter(|n| is_map(n)) {
        if let Some(inner) = a.read(name).ok().and_then(|b| Archive::from_bytes(b).ok()) {
            terrains(&inner, &format!("{at}/{name}"), out);
        }
    }
}

/// What 12 to 11 has to refuse, read from the bytes directly (not through the codec under test): a texture past 15 or
/// texture bits in a corner's 16-bit texture word, or more than 16 ground tiles.
fn v11_cant_hold(b: &[u8]) -> bool {
    let u32_at = |o: usize| u32::from_le_bytes(b[o..o + 4].try_into().unwrap()) as usize;
    let ground = u32_at(13);
    let cliffs_at = 17 + ground * 4;
    let size_at = cliffs_at + 4 + u32_at(cliffs_at) * 4;
    let (w, h) = (u32_at(size_at), u32_at(size_at + 4));
    let body = size_at + 16;
    ground > 16 || (0..w * h).any(|i| {
        let p = body + i * 8 + 4;
        let word = u16::from_le_bytes([b[p], b[p + 1]]);
        word & 0x3f > 15 || word >> 10 != 0
    })
}

#[test]
fn real_terrains_change_version_and_back_byte_for_byte() {
    let Some(dir) = corpus() else {
        return common::skip_or_fail("no map corpus (smoketest_maps or W3PROJ_CORPUS)");
    };
    let mut paths = Vec::new();
    maps(&dir, &mut paths);
    let mut found = Vec::new();
    for p in &paths {
        if let Ok(a) = Archive::open(p) {
            terrains(&a, &p.display().to_string(), &mut found);
        }
    }
    let (mut v11, mut v12, mut v12_fits, mut v12_refused, mut bad) = (0, 0, 0, 0, Vec::new());
    for (at, b) in &found {
        let version = b.get(4..8).map(|v| u32::from_le_bytes(v.try_into().unwrap()));
        let other = match version {
            Some(11) => 12,
            Some(12) => 11,
            _ => continue,
        };
        // A file that doesn't read is the round trip checker's business (`w3proj verify`).
        if w3proj::w3e::to_text(b).is_err() {
            continue;
        }
        match (other, w3proj::w3e::with_version(b, other)) {
            (12, Ok(up)) => {
                v11 += 1;
                match w3proj::w3e::with_version(&up, 11) {
                    Ok(back) if back == *b => {}
                    Ok(_) => bad.push(format!("{at}: 11 to 12 to 11 gave other bytes")),
                    Err(e) => bad.push(format!("{at}: 12 back to 11 refused: {e}")),
                }
            }
            (12, Err(e)) => bad.push(format!("{at}: 11 to 12 refused: {e}")),
            (_, Ok(down)) => {
                v12 += 1;
                v12_fits += 1;
                if v11_cant_hold(b) {
                    bad.push(format!("{at}: 12 to 11 should have been refused"));
                }
                match w3proj::w3e::with_version(&down, 12) {
                    Ok(back) if back == *b => {}
                    Ok(_) => bad.push(format!("{at}: 12 to 11 to 12 gave other bytes")),
                    Err(e) => bad.push(format!("{at}: 11 back to 12 refused: {e}")),
                }
            }
            (_, Err(e)) => {
                v12 += 1;
                v12_refused += 1;
                if !v11_cant_hold(b) {
                    bad.push(format!("{at}: 12 to 11 refused though it fits: {e}"));
                }
            }
        }
    }
    println!("{v11} terrains of version 11, {v12} of 12 ({v12_fits} also fit 11, {v12_refused} refused)");
    assert!(bad.is_empty(), "{}", bad.join("\n"));
    assert!(v11 >= 5 && v12 >= 5, "too few terrains compared: {v11} of version 11, {v12} of 12");
}
