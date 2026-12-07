//! Minimal, dependency-light MPQ v1 reader/writer for Warcraft III maps.

mod adpcm;
pub mod attributes;
pub mod crypto;
mod huffman;
mod huffman_tables;
pub mod name;
mod read;
mod write;

pub use read::{decode_budget, Archive, BlockEntry, HashEntry, Header, Slot, BUDGET_USED_UP};
pub use write::{hash_table_size_for, ArchiveBuilder, WriteOptions};

pub mod flags {
    pub const IMPLODE: u32 = 0x0000_0100;
    pub const COMPRESS: u32 = 0x0000_0200;
    pub const ENCRYPTED: u32 = 0x0001_0000;
    pub const FIX_KEY: u32 = 0x0002_0000;
    pub const SINGLE_UNIT: u32 = 0x0100_0000;
    pub const DELETE_MARKER: u32 = 0x0200_0000;
    pub const SECTOR_CRC: u32 = 0x0400_0000;
    pub const EXISTS: u32 = 0x8000_0000;
}

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("io: {0}")]
    Io(#[from] std::io::Error),
    #[error("no MPQ header found")]
    NotAnArchive,
    #[error("file not found in archive: {0}")]
    FileNotFound(String),
    #[error("encrypted file needs its name to be decrypted")]
    NeedsName,
    #[error("corrupt archive: {0}")]
    Corrupt(&'static str),
    #[error("{0} decompression failed")]
    Decompress(&'static str),
    #[error("unsupported compression mask 0x{0:02x}")]
    UnsupportedCompression(u8),
    #[error("refused to decode: {0}")]
    Limit(&'static str),
}

pub type Result<T> = std::result::Result<T, Error>;

/// Sector size for the header's shift. Protected maps write nonsense there, so it's capped: the
/// game reads such maps, and reader and writer have to agree.
pub(crate) fn sector_size(shift: u16) -> usize {
    512usize << shift.min(20)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn write_then_read() {
        let mut b = ArchiveBuilder::new(WriteOptions::default());
        let big: Vec<u8> = (0..20_000u32).flat_map(|i| (i % 251).to_le_bytes()).collect();
        b.add("war3map.j", b"function main takes nothing returns nothing\nendfunction".to_vec());
        b.add("war3mapImported/model.mdx", big.clone());
        b.add("empty.txt", Vec::new());
        let bytes = b.write(b"HM3W").unwrap();
        assert_eq!(&bytes[512..516], b"MPQ\x1A");

        let a = Archive::from_bytes(bytes).unwrap();
        assert_eq!(a.prefix().len(), 512);
        assert_eq!(&a.prefix()[..4], b"HM3W");
        assert!(a.read("WAR3MAP.J").unwrap().starts_with(b"function main"));
        assert_eq!(a.read("war3mapImported\\model.mdx").unwrap(), big);
        assert_eq!(a.read("empty.txt").unwrap(), b"");
        let list = String::from_utf8(a.read("(listfile)").unwrap()).unwrap();
        assert!(list.contains("war3mapImported\\model.mdx"));
    }

    /// A campaign's chapter maps are stored whole, as the game's campaigns hold them: the World Editor's Edit Map
    /// can't open a compressed one (we-drive 2026-11-17, "Main map file could not be opened").
    #[test]
    fn chapter_maps_are_stored_not_compressed() {
        let inner: Vec<u8> = vec![b'a'; 20_000];
        let mut b = ArchiveBuilder::new(WriteOptions::default());
        b.add("Chapter 1.w3x", inner.clone());
        b.add("Old Map.W3M", inner.clone());
        b.add("war3campaign.w3u", inner.clone());
        let a = Archive::from_bytes(b.write(b"HM3W").unwrap()).unwrap();
        let flags_of = |n: &str| a.find(n).unwrap().block.flags;
        assert_eq!(flags_of("Chapter 1.w3x"), flags::EXISTS);
        assert_eq!(flags_of("Old Map.W3M"), flags::EXISTS);
        // Control: any other file of the same bytes is compressed.
        assert_eq!(flags_of("war3campaign.w3u"), flags::EXISTS | flags::COMPRESS);
        assert_eq!(a.read("Chapter 1.w3x").unwrap(), inner);
    }

    /// Files whose format is compressed already (sounds, pictures, archives, JPEG BLPs) are stored whole without zlib
    /// being tried (M-P2-8); palette and DXT BLPs and other files of the same bytes still are compressed (control).
    /// All of them read back, and a BLP too short for its header is no trouble.
    #[test]
    fn compressed_formats_are_stored_not_compressed_again() {
        let body = vec![b'a'; 20_000];
        let blp = |head: &[u8]| [head, &body[..]].concat();
        let files: Vec<(&str, Vec<u8>, u32)> = vec![
            ("war3mapImported\\theme.mp3", body.clone(), flags::EXISTS),
            ("sound\\a.OGG", body.clone(), flags::EXISTS),
            ("music.flac", body.clone(), flags::EXISTS),
            ("loading.jpeg", body.clone(), flags::EXISTS),
            ("ui\\icon.png", body.clone(), flags::EXISTS),
            ("pack.zip", body.clone(), flags::EXISTS),
            ("jpeg1.blp", blp(b"BLP1\0\0\0\0"), flags::EXISTS),
            ("jpeg2.BLP", blp(b"BLP2\x01\0\0\0\0"), flags::EXISTS),
            ("palette1.blp", blp(b"BLP1\x01\0\0\0"), flags::EXISTS | flags::COMPRESS),
            ("dxt2.blp", blp(b"BLP2\x01\0\0\0\x02"), flags::EXISTS | flags::COMPRESS),
            ("short.blp", b"BLP1\0".to_vec(), flags::EXISTS | flags::COMPRESS),
            ("not-a-blp.blp", body.clone(), flags::EXISTS | flags::COMPRESS),
            ("sound\\a.wav", body.clone(), flags::EXISTS | flags::COMPRESS),
            ("units\\a.mdx", body.clone(), flags::EXISTS | flags::COMPRESS),
            ("mp3.txt", body.clone(), flags::EXISTS | flags::COMPRESS),
        ];
        let mut b = ArchiveBuilder::new(WriteOptions::default());
        for (name, data, _) in &files {
            b.add(name, data.clone());
        }
        let a = Archive::from_bytes(b.write(b"HM3W").unwrap()).unwrap();
        for (name, data, want) in &files {
            let block = a.find(name).unwrap().block;
            assert_eq!(block.flags, *want, "{name}");
            if *want == flags::EXISTS {
                assert_eq!(block.compressed_size, block.file_size, "{name}: stored as it is");
            }
            assert_eq!(&a.read(name).unwrap(), data, "{name}");
        }
    }

    #[test]
    fn a_nonsense_sector_size_still_round_trips() {
        let mut b = ArchiveBuilder::new(WriteOptions { sector_size_shift: 0xffff, ..WriteOptions::default() });
        b.add("war3map.j", vec![7; 5000]);
        let a = Archive::from_bytes(b.write(b"HM3W").unwrap()).unwrap();
        assert_eq!(a.header().sector_size_shift, 0xffff);
        assert_eq!(a.read("war3map.j").unwrap(), vec![7; 5000]);
    }

    /// An uncompressed archive of one file, encrypted afterwards as protected maps have it (the
    /// writer never encrypts). Every sector has its own key.
    fn encrypted_archive(name: &str, data: &[u8], fix_key: bool) -> Vec<u8> {
        let options = WriteOptions { compress: false, listfile: false, ..WriteOptions::default() };
        let sector = 512 << options.sector_size_shift;
        let mut b = ArchiveBuilder::new(options);
        b.add(name, data.to_vec());
        let mut bytes = b.write(b"HM3W").unwrap();

        let u32_at = |b: &[u8], at: usize| u32::from_le_bytes(b[at..at + 4].try_into().unwrap());
        let block_table = 512 + u32_at(&bytes, 512 + 20) as usize;
        let table_key = crypto::hash_string("(block table)", crypto::HASH_FILE_KEY);
        let mut block: Vec<u32> = (0..4).map(|i| u32_at(&bytes, block_table + i * 4)).collect();
        crypto::decrypt(&mut block, table_key);
        let (pos, size) = (block[0], block[2]);
        block[3] |= flags::ENCRYPTED | if fix_key { flags::FIX_KEY } else { 0 };
        crypto::encrypt(&mut block, table_key);
        for (i, w) in block.iter().enumerate() {
            bytes[block_table + i * 4..block_table + i * 4 + 4].copy_from_slice(&w.to_le_bytes());
        }

        let key = crypto::file_key(name, pos, size, fix_key);
        let body = 512 + pos as usize;
        for (i, chunk) in bytes[body..body + data.len()].chunks_mut(sector).enumerate() {
            let mut words: Vec<u32> = chunk.chunks_exact(4).map(|w| u32::from_le_bytes(w.try_into().unwrap())).collect();
            crypto::encrypt(&mut words, key.wrapping_add(i as u32));
            for (at, w) in words.iter().enumerate() {
                chunk[at * 4..at * 4 + 4].copy_from_slice(&w.to_le_bytes());
            }
        }
        bytes
    }

    #[test]
    fn encrypted_files_are_read_back() {
        // Two and a bit sectors, so that the per-sector key and the tail both matter.
        let data: Vec<u8> = (0..8195u32).map(|i| (i % 251) as u8).collect();
        for fix_key in [false, true] {
            let a = Archive::from_bytes(encrypted_archive(r"scripts\war3map.j", &data, fix_key)).unwrap();
            assert_eq!(a.read(r"scripts\war3map.j").unwrap(), data, "fix_key {fix_key}");
        }
    }

    fn with_attributes(attrs: bool) -> Vec<u8> {
        let mut b = ArchiveBuilder::new(WriteOptions { attributes: attrs, ..WriteOptions::default() });
        b.add("war3map.j", vec![3; 9000]);
        b.add("war3map.w3i", (0..300u32).map(|i| i as u8).collect());
        b.add("empty.txt", Vec::new());
        b.add("Chapter.w3x", vec![9; 100]);
        // A stale one from the caller is replaced, never packed.
        b.add("(attributes)", vec![1, 2, 3]);
        b.write(b"HM3W").unwrap()
    }

    /// The World Editor's layout (cli/tests/attributes.rs reads it off real maps): CRC32 only, one per block, block
    /// order; (listfile) second last, (attributes) last with CRC 0.
    #[test]
    fn attributes_hold_a_crc_per_block_and_end_the_archive() {
        let a = Archive::from_bytes(with_attributes(true)).unwrap();
        let n = a.header().block_table_entries as usize;
        assert_eq!(n, 6, "four files, (listfile) and (attributes)");
        let raw = a.read("(attributes)").unwrap();
        assert_eq!(raw.len(), 8 + 4 * n);
        let attrs = attributes::Attributes::parse(&raw, n).unwrap();
        assert_eq!((attrs.version, attrs.flags), (100, attributes::CRC32));
        assert!(attrs.time.is_empty() && attrs.hash16.is_empty());
        let mut seen = 0;
        for slot in a.slots() {
            let i = slot.hash.block_index as usize;
            let data = a.read_block(&slot.block, None).unwrap();
            if i == n - 1 {
                assert_eq!(data, raw, "the last block is (attributes)");
                assert_eq!(attrs.crc32[i], 0);
            } else {
                assert_eq!(attrs.crc32[i], attributes::crc32(&data), "block {i}");
            }
            seen += 1;
        }
        assert_eq!(seen, n);
        assert_eq!(a.find("(listfile)").unwrap().hash.block_index as usize, n - 2);
        let list = String::from_utf8(a.read("(listfile)").unwrap()).unwrap();
        assert!(!list.contains("(attributes)"), "(listfile) names no bookkeeping: {list}");
        assert_eq!(a.read("war3map.j").unwrap(), vec![3; 9000]);
    }

    #[test]
    fn attributes_are_deterministic_and_off_by_default() {
        assert_eq!(with_attributes(true), with_attributes(true));
        let plain = Archive::from_bytes(with_attributes(false)).unwrap();
        // Off: the writer adds nothing, and what the caller gave goes in as it is (today's behaviour).
        assert_eq!(plain.read("(attributes)").unwrap(), vec![1, 2, 3]);
        assert_eq!(plain.header().block_table_entries, 6);
    }

    #[test]
    fn deterministic() {
        let make = || {
            let mut b = ArchiveBuilder::new(WriteOptions::default());
            b.add("b.txt", vec![1; 9000]);
            b.add("a.txt", vec![2; 100]);
            b.write(&[]).unwrap()
        };
        assert_eq!(make(), make());
    }
}
