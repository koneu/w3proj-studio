//! Deterministic MPQ v1 writer.
//!
//! Output depends only on the input files and options (sorted names, fixed
//! compression level, no timestamps), so packing the same project twice
//! yields byte-identical archives.

use flate2::{Compress, Compression, FlushCompress, Status};

use crate::crypto::{self, HASH_FILE_KEY, HASH_NAME_A, HASH_NAME_B, HASH_TABLE_OFFSET};
use crate::{attributes, flags, Error, Result};

/// The hash table size the writer gives an archive of `files` entries (its (listfile) and (attributes) counted):
/// room for a quarter more than the files, at least `min`, a power of two.
pub fn hash_table_size_for(files: usize, min: u32) -> u32 {
    (files as u32 * 4).div_ceil(3).max(1).max(min).next_power_of_two()
}

#[derive(Debug, Clone)]
pub struct WriteOptions {
    /// Sector size is `512 << shift`. WC3's editor uses 3 (4 KiB).
    pub sector_size_shift: u16,
    /// Minimum hash table size; rounded up to a power of two that fits.
    pub min_hash_table_size: u32,
    pub compress: bool,
    pub listfile: bool,
    /// Ends the archive with an `(attributes)` as the World Editor's save has it: version 100, flags 0x1 (CRC32
    /// only, so no time stamps), the CRC32 of each block's file bytes and 0 for its own block. One given with
    /// `add` is replaced.
    pub attributes: bool,
}

impl Default for WriteOptions {
    fn default() -> Self {
        WriteOptions {
            sector_size_shift: 3,
            min_hash_table_size: 16,
            compress: true,
            listfile: true,
            attributes: false,
        }
    }
}

#[derive(Default)]
pub struct ArchiveBuilder {
    files: Vec<(String, Vec<u8>)>,
    /// Each file's place in `files`, by its name in upper case.
    index: std::collections::HashMap<String, usize>,
    pub options: WriteOptions,
}

impl ArchiveBuilder {
    pub fn new(options: WriteOptions) -> Self {
        ArchiveBuilder {
            files: Vec::new(),
            index: Default::default(),
            options,
        }
    }

    /// Adds a file. Names use `\` separators; `/` is normalised. A file of the same name (any case) is
    /// replaced: its name and bytes become the new ones (the archive's order comes from the names alone).
    pub fn add(&mut self, name: &str, data: Vec<u8>) {
        let name = name.replace('/', "\\");
        let key = name.to_ascii_uppercase();
        match self.index.get(&key) {
            Some(&i) => self.files[i] = (name, data),
            None => {
                self.index.insert(key, self.files.len());
                self.files.push((name, data));
            }
        }
    }

    pub fn len(&self) -> usize {
        self.files.len()
    }

    pub fn is_empty(&self) -> bool {
        self.files.is_empty()
    }

    /// Writes `prefix` (padded to 512 bytes) followed by the archive.
    pub fn write(self, prefix: &[u8]) -> Result<Vec<u8>> {
        self.write_within(prefix, u32::MAX as usize)
    }

    /// `write`, refusing an archive past `limit` bytes: MPQ v1 holds its offsets and sizes in 32 bits, and one past
    /// them would wrap into an archive that points at the wrong bytes.
    fn write_within(mut self, prefix: &[u8], limit: usize) -> Result<Vec<u8>> {
        let offset = |n: usize| -> Result<u32> {
            if n > limit {
                return Err(Error::Corrupt("archive too large for MPQ v1 (4 GiB)"));
            }
            Ok(n as u32)
        };
        self.files
            .sort_by_key(|(n, _)| n.to_ascii_uppercase());
        if self.options.listfile {
            // Each name in the bytes it stands for (`name::name_bytes`): one read in another code page goes back as it was.
            let list = self
                .files
                .iter()
                .filter(|(n, _)| !n.starts_with('('))
                .map(|(n, _)| crate::name::name_bytes(n))
                .collect::<Vec<_>>()
                .join(&b"\r\n"[..]);
            self.files.retain(|(n, _)| !n.eq_ignore_ascii_case("(listfile)"));
            self.files.push(("(listfile)".into(), list));
        }
        if self.options.attributes {
            self.files.retain(|(n, _)| !n.eq_ignore_ascii_case(attributes::NAME));
            // Block i holds file i, and (attributes) comes last, as in the World Editor's maps.
            let mut crc32: Vec<u32> = self.files.iter().map(|(_, d)| attributes::crc32(d)).collect();
            crc32.push(0);
            let a = attributes::Attributes { version: attributes::VERSION, flags: attributes::CRC32, crc32, time: vec![], hash16: vec![] };
            self.files.push((attributes::NAME.into(), a.to_bytes()));
        }

        let mut out = prefix.to_vec();
        out.resize(prefix.len().div_ceil(512) * 512, 0);
        let base = out.len();
        out.extend_from_slice(&[0u8; 32]); // header, filled in at the end

        let sector = crate::sector_size(self.options.sector_size_shift);
        let compress = self.options.compress;
        // The files are encoded side by side and appended in their order, each as soon as it and those before it are
        // done: the archive is the same as one encoded file after file. Each file's bytes are freed once encoded, and
        // each block once it is in `out`: the archive isn't held beside all of its files.
        let mut blocks: Vec<[u32; 4]> = Vec::with_capacity(self.files.len());
        encode_all(
            &mut self.files,
            |name, data| {
                let whole = is_nested_map(name) || is_compressed_already(name, &data);
                encode_file(data, sector, compress && !whole)
            },
            |encoded| {
                let (bytes, fl, size) = encoded?;
                let pos = offset(out.len() - base)?;
                out.extend_from_slice(&bytes);
                // The archive's end bounds the block's stored size; its file size is checked on its own.
                offset(out.len() - base)?;
                blocks.push([pos, bytes.len() as u32, offset(size)?, fl]);
                Ok(())
            },
        )?;

        let size = hash_table_size_for(self.files.len(), self.options.min_hash_table_size);
        let mut hash = vec![[u32::MAX; 4]; size as usize];
        for (i, (name, _)) in self.files.iter().enumerate() {
            let mut slot = (crypto::hash_string(name, HASH_TABLE_OFFSET) & (size - 1)) as usize;
            while hash[slot][3] != u32::MAX {
                slot = (slot + 1) % size as usize;
            }
            hash[slot] = [
                crypto::hash_string(name, HASH_NAME_A),
                crypto::hash_string(name, HASH_NAME_B),
                0, // locale neutral, platform 0
                i as u32,
            ];
        }

        let hash_pos = offset(out.len() - base)?;
        write_table(&mut out, &hash, "(hash table)");
        let block_pos = offset(out.len() - base)?;
        write_table(&mut out, &blocks, "(block table)");
        let archive_size = offset(out.len() - base)?;

        let h = &mut out[base..base + 32];
        h[0..4].copy_from_slice(b"MPQ\x1A");
        h[4..8].copy_from_slice(&32u32.to_le_bytes());
        h[8..12].copy_from_slice(&archive_size.to_le_bytes());
        h[12..14].copy_from_slice(&0u16.to_le_bytes());
        h[14..16].copy_from_slice(&self.options.sector_size_shift.to_le_bytes());
        h[16..20].copy_from_slice(&hash_pos.to_le_bytes());
        h[20..24].copy_from_slice(&block_pos.to_le_bytes());
        h[24..28].copy_from_slice(&size.to_le_bytes());
        h[28..32].copy_from_slice(&(blocks.len() as u32).to_le_bytes());
        Ok(out)
    }
}

fn write_table(out: &mut Vec<u8>, rows: &[[u32; 4]], key_name: &str) {
    let mut words: Vec<u32> = rows.iter().flatten().copied().collect();
    crypto::encrypt(&mut words, crypto::hash_string(key_name, HASH_FILE_KEY));
    for w in words {
        out.extend_from_slice(&w.to_le_bytes());
    }
}

/// A chapter map inside a campaign: the campaigns of the game hold them stored whole (block flags 0x80000000), and the
/// World Editor's Edit Map can't open a compressed one ("Main map file could not be opened", we-drive 2026-11-17).
fn is_nested_map(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".w3x") || lower.ends_with(".w3m")
}

/// Formats that hold their content compressed already: zlib gains next to nothing on them and the sector was mostly
/// thrown away after trying (M-P2-8), so they are stored whole (block flags 0x80000000, as a chapter map; the game
/// reads such a block as it reads its own uncompressed files). By name, and a BLP by its header when it holds JPEG
/// (BLP1: content 0; BLP2: encoding 0), not a palette or DXT texture zlib still shrinks.
fn is_compressed_already(name: &str, data: &[u8]) -> bool {
    const COMPRESSED: &[&str] = &["mp3", "ogg", "flac", "jpg", "jpeg", "png", "gif", "webp", "zip", "gz", "7z", "rar", "bik", "w3n"];
    let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    if COMPRESSED.contains(&ext.as_str()) {
        return true;
    }
    if ext != "blp" {
        return false;
    }
    match data.get(..4) {
        Some(b"BLP1") => data.get(4..8) == Some(&[0, 0, 0, 0][..]),
        Some(b"BLP2") => data.get(8) == Some(&0),
        _ => false,
    }
}

/// Archives of fewer file bytes than this are encoded on one thread (`encode_all`). Below the 64-file archive of
/// `files_encoded_side_by_side_make_the_same_archive_as_before` (about 700 KB), so that test still runs side by side.
const SIDE_BY_SIDE_FROM: usize = 256 << 10;

/// A file's block, flags and size (`encode_all`).
type Encoded = Result<(Vec<u8>, u32, usize)>;

/// Runs `encode` over every file (its bytes taken out of `files`) on as many threads as the machine has, a file at a
/// time each, and hands the results to `sink` on this thread in the files' order, each with the file's size. An error
/// from `sink` stops the encoding and is returned.
fn encode_all(
    files: &mut [(String, Vec<u8>)],
    encode: impl Fn(&str, Vec<u8>) -> Result<(Vec<u8>, u32)> + Sync,
    mut sink: impl FnMut(Encoded) -> Result<()>,
) -> Result<()> {
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    type Job<'a> = std::sync::Mutex<Option<(&'a str, Vec<u8>)>>;
    let jobs: Vec<Job> = files.iter_mut().map(|(n, d)| std::sync::Mutex::new(Some((n.as_str(), std::mem::take(d))))).collect();
    let take = |i: usize| jobs[i].lock().unwrap_or_else(|e| e.into_inner()).take().expect("each file is taken once");
    let run = |(name, data): (&str, Vec<u8>)| {
        let size = data.len();
        encode(name, data).map(|(b, f)| (b, f, size))
    };
    // A small archive (a few files, a test map) is encoded on this thread: threads cost more than they save there,
    // and verify's hostile rounds run many packs side by side already.
    let total: usize = jobs.iter().map(|j| j.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map_or(0, |(_, d)| d.len())).sum();
    let threads = if total < SIDE_BY_SIDE_FROM { 1 } else { std::thread::available_parallelism().map_or(1, |n| n.get()).min(jobs.len()) };
    if threads <= 1 {
        return (0..jobs.len()).try_for_each(|i| sink(run(take(i))));
    }
    let (next, stop) = (AtomicUsize::new(0), AtomicBool::new(false));
    std::thread::scope(|s| {
        let (tx, rx) = std::sync::mpsc::channel();
        for _ in 0..threads {
            let tx = tx.clone();
            let (next, stop, take, run, jobs) = (&next, &stop, &take, &run, &jobs);
            s.spawn(move || {
                while !stop.load(Ordering::Relaxed) {
                    let i = next.fetch_add(1, Ordering::Relaxed);
                    if i >= jobs.len() || tx.send((i, run(take(i)))).is_err() {
                        break;
                    }
                }
            });
        }
        drop(tx);
        let mut waiting = std::collections::BTreeMap::new();
        let mut at = 0;
        for (i, r) in rx {
            waiting.insert(i, r);
            while let Some(r) = waiting.remove(&at) {
                at += 1;
                if let Err(e) = sink(r) {
                    stop.store(true, Ordering::Relaxed);
                    return Err(e);
                }
            }
        }
        Ok(())
    })
}

/// Encodes one file as a sectored block. Returns (bytes, flags).
fn encode_file(data: Vec<u8>, sector: usize, compress: bool) -> Result<(Vec<u8>, u32)> {
    if data.is_empty() {
        return Ok((Vec::new(), flags::EXISTS));
    }
    if !compress {
        return Ok((data, flags::EXISTS));
    }
    let n = data.len().div_ceil(sector);
    let table_len = (n + 1) * 4;
    let mut offsets = Vec::with_capacity(n + 1);
    // The sector offset table first (filled in at the end), then the sectors, in one buffer.
    let mut out = vec![0u8; table_len];
    // One zlib stream per sector, as before, with the compressor and its output buffer made once per file.
    let mut zlib = Compress::new(Compression::new(6), true);
    // Room for the largest sector of this file, not for a whole sector: a damaged header's shift (verify packs what it
    // read) claims 512 MiB sectors, and each file reserved that much. A stream that pays is shorter than its sector,
    // so this room changes no output.
    let mut z = Vec::with_capacity(sector.min(data.len()));
    for chunk in data.chunks(sector) {
        offsets.push(out.len() as u32);
        zlib.reset();
        z.clear();
        // The output stops at the buffer's room (this chunk's size at least): a stream that doesn't end within it doesn't pay
        // (the sector is stored as it is), so the rest of it is never made.
        let status = zlib.compress_vec(chunk, &mut z, FlushCompress::Finish).map_err(|e| Error::Io(std::io::Error::other(e)))?;
        if status == Status::StreamEnd && z.len() + 1 < chunk.len() {
            out.push(0x02);
            out.extend_from_slice(&z);
        } else {
            out.extend_from_slice(chunk);
        }
    }
    offsets.push(out.len() as u32);
    if out.len() > u32::MAX as usize {
        return Err(Error::Corrupt("file too large for MPQ v1"));
    }
    for (i, o) in offsets.into_iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&o.to_le_bytes());
    }
    Ok((out, flags::EXISTS | flags::COMPRESS))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A name added again (any case, either separator) replaces the file: one entry, the last name and bytes, and
    /// the same archive as one built with the last add alone.
    #[test]
    fn a_file_added_again_replaces_the_first() {
        let mut b = ArchiveBuilder::new(WriteOptions::default());
        b.add("war3map.j", vec![1; 10]);
        b.add("dir/a.mdx", vec![2; 10]);
        b.add("z.txt", vec![3; 10]);
        b.add("WAR3MAP.J", vec![4; 10]);
        b.add("DIR\\A.mdx", vec![5; 10]);
        assert_eq!(b.len(), 3);
        let twice = b.write(&[]).unwrap();
        let mut once = ArchiveBuilder::new(WriteOptions::default());
        once.add("z.txt", vec![3; 10]);
        once.add("DIR\\A.mdx", vec![5; 10]);
        once.add("WAR3MAP.J", vec![4; 10]);
        assert_eq!(twice, once.write(&[]).unwrap());
        let back = crate::Archive::from_bytes(twice).unwrap();
        assert_eq!(back.read("war3map.j").unwrap(), vec![4; 10]);
        assert_eq!(back.read("dir\\a.mdx").unwrap(), vec![5; 10]);
    }

    /// An archive past what 32-bit offsets hold is refused, not wrapped into one that points at the wrong bytes. Four
    /// GiB is too much for a test, so the limit is lowered: the same code with the real limit is `write`. The control:
    /// the archive at the limit is written, and reads back.
    #[test]
    fn an_archive_past_32_bit_offsets_is_refused() {
        let build = || {
            let mut b = ArchiveBuilder::new(WriteOptions { compress: false, ..WriteOptions::default() });
            b.add("a.bin", vec![1; 3000]);
            b.add("b.bin", vec![2; 3000]);
            b
        };
        let whole = build().write(&[]).unwrap();
        let size = whole.len();
        assert_eq!(build().write_within(&[], size).unwrap(), whole);
        let back = crate::Archive::from_bytes(whole).unwrap();
        assert_eq!(back.read("b.bin").unwrap(), vec![2; 3000]);
        for limit in [size - 1, 4000, 3000, 100] {
            assert!(build().write_within(&[], limit).is_err(), "{limit}");
        }
    }

    /// The files are encoded side by side (`encode_all`): the archive is still the one encoding them one after the other
    /// made. Many files of mixed sizes and contents (text that compresses, noise that doesn't, files of a few bytes,
    /// empty ones, a chapter map stored whole), checked against the archive's CRC-32 as the encoder before was made it
    /// (one `ZlibEncoder` per sector, file after file), and read back.
    #[test]
    fn files_encoded_side_by_side_make_the_same_archive_as_before() {
        let mut b = ArchiveBuilder::new(WriteOptions::default());
        let mut seed = 0x1234_5678u32;
        let mut noise = |n: usize| {
            (0..n)
                .map(|_| {
                    seed ^= seed << 13;
                    seed ^= seed >> 17;
                    seed ^= seed << 5;
                    seed as u8
                })
                .collect::<Vec<u8>>()
        };
        let mut want = Vec::new();
        for i in 0..64usize {
            let size = [0, 1, 3, 100, 4095, 4096, 4097, 20_000, 70_000][i % 9] + i;
            let bytes = match i % 3 {
                0 => format!("line {i}\n").repeat(size + 1).into_bytes()[..size].to_vec(),
                1 => noise(size),
                _ => [format!("head {i}").into_bytes(), noise(size / 2), vec![b'z'; size / 2]].concat(),
            };
            let name = if i == 5 { "Chapter.w3x".to_string() } else { format!("dir{}\\file{i}.bin", i % 4) };
            want.push((name.clone(), bytes.clone()));
            b.add(&name, bytes);
        }
        let out = b.write(&[]).unwrap();
        assert_eq!((out.len(), attributes::crc32(&out)), (439_308, 2_495_175_506));
        let back = crate::Archive::from_bytes(out).unwrap();
        for (name, bytes) in want {
            assert_eq!(back.read(&name).unwrap(), bytes, "{name}");
        }
    }
}
