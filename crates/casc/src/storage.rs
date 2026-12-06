//! Local CASC storage: build info, index files, data archives, BLTE and the
//! encoding table. Everything here is product-independent; the namespace
//! (paths → content keys) lives in `tvfs`.

use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use crate::{Error, Result};

pub type CKey = [u8; 16];
pub type EKey = [u8; 16];

pub fn parse_hex<const N: usize>(s: &str) -> Option<[u8; N]> {
    let s = s.trim();
    if s.len() < N * 2 {
        return None;
    }
    let mut out = [0u8; N];
    for (i, o) in out.iter_mut().enumerate() {
        *o = u8::from_str_radix(s.get(i * 2..i * 2 + 2)?, 16).ok()?;
    }
    Some(out)
}

pub fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// One row of `.build.info`.
#[derive(Debug, Clone)]
pub struct BuildInfo {
    pub product: String,
    pub version: String,
    pub build_key: String,
    pub active: bool,
}

pub fn read_build_info(install: &Path) -> Result<Vec<BuildInfo>> {
    let text = std::fs::read_to_string(install.join(".build.info"))
        .map_err(|e| Error::Storage(format!(".build.info: {e}")))?;
    let mut lines = text.lines();
    let header: Vec<String> = lines
        .next()
        .unwrap_or_default()
        .split('|')
        .map(|h| h.split('!').next().unwrap_or("").to_string())
        .collect();
    let col = |name: &str| header.iter().position(|h| h == name);
    let (p, v, b, a) = (col("Product"), col("Version"), col("Build Key"), col("Active"));
    Ok(lines
        .filter(|l| !l.trim().is_empty())
        .map(|l| {
            let f: Vec<&str> = l.split('|').collect();
            let get = |i: Option<usize>| i.and_then(|i| f.get(i)).unwrap_or(&"").to_string();
            BuildInfo {
                product: get(p),
                version: get(v),
                build_key: get(b),
                active: get(a) == "1",
            }
        })
        .collect())
}

/// `key = value [value…]` config files under `Data/config/xx/yy/<hash>`.
pub fn read_config(data_dir: &Path, key: &str) -> Result<HashMap<String, Vec<String>>> {
    // The key names the folders it lies in: a key that isn't hex can't name them.
    if key.len() < 4 || !key.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Error::Storage(format!("config key {key:?} is not a hash")));
    }
    let path = data_dir.join("config").join(&key[0..2]).join(&key[2..4]).join(key);
    let text = std::fs::read_to_string(&path)
        .map_err(|e| Error::Storage(format!("config {key}: {e}")))?;
    Ok(text
        .lines()
        .filter(|l| !l.starts_with('#'))
        .filter_map(|l| {
            let (k, v) = l.split_once(" = ")?;
            Some((k.trim().to_string(), v.split_whitespace().map(str::to_string).collect()))
        })
        .collect())
}

#[derive(Clone, Copy, Debug)]
struct Location {
    archive: u16,
    offset: u32,
    size: u32,
}

pub struct Storage {
    data_dir: PathBuf,
    /// First 9 bytes of an encoding key → location in `data.NNN`.
    index: HashMap<[u8; 9], Location>,
    /// Content key → encoding key.
    encoding: HashMap<CKey, EKey>,
    archives: Mutex<HashMap<u16, Arc<File>>>,
    pub build_config: HashMap<String, Vec<String>>,
    pub build: BuildInfo,
}

impl Storage {
    /// Opens the storage of `product` (e.g. "w3") in a game install folder.
    pub fn open(install: &Path, product: &str) -> Result<Storage> {
        let build = read_build_info(install)?
            .into_iter()
            .find(|b| b.product == product && b.active)
            .ok_or_else(|| Error::Storage(format!("product {product} not found in .build.info")))?;
        let data_dir = install.join("Data");
        let build_config = read_config(&data_dir, &build.build_key)?;
        let index = read_indices(&data_dir.join("data"))?;
        let mut s = Storage {
            data_dir,
            index,
            encoding: HashMap::new(),
            archives: Mutex::new(HashMap::new()),
            build_config,
            build,
        };
        let enc_ekey = s
            .config_key(1, "encoding")
            .ok_or_else(|| Error::Storage("build config has no encoding key".into()))?;
        let enc = s.read_ekey(&enc_ekey)?;
        s.encoding = parse_encoding(&enc)?;
        Ok(s)
    }

    /// The `n`th hash of a build config entry (0 = content key, 1 = encoding key).
    pub fn config_key(&self, n: usize, name: &str) -> Option<[u8; 16]> {
        parse_hex(self.build_config.get(name)?.get(n)?)
    }

    pub fn ekey_for(&self, ckey: &CKey) -> Option<EKey> {
        self.encoding.get(ckey).copied()
    }

    pub fn has_ekey(&self, ekey: &EKey) -> bool {
        let short: [u8; 9] = ekey[..9].try_into().unwrap();
        self.index.contains_key(&short)
    }

    pub fn read_ckey(&self, ckey: &CKey) -> Result<Vec<u8>> {
        let ekey = self
            .ekey_for(ckey)
            .ok_or_else(|| Error::NotFound(format!("content key {}", hex(ckey))))?;
        self.read_ekey(&ekey)
    }

    pub fn read_ekey(&self, ekey: &[u8]) -> Result<Vec<u8>> {
        let short: [u8; 9] = ekey
            .get(..9)
            .and_then(|k| k.try_into().ok())
            .ok_or_else(|| Error::NotFound(format!("encoding key {} is too short", hex(ekey))))?;
        let loc = *self
            .index
            .get(&short)
            .ok_or_else(|| Error::NotFound(format!("encoding key {} is not stored locally", hex(ekey))))?;
        let file = {
            // Held only to find or open the data file: the read below runs outside it, so reads of game data don't
            // wait for each other.
            let mut files = self.archives.lock().unwrap_or_else(|e| e.into_inner());
            match files.get(&loc.archive) {
                Some(f) => f.clone(),
                None => {
                    let path = self.data_dir.join("data").join(format!("data.{:03}", loc.archive));
                    let f = Arc::new(File::open(&path).map_err(|e| Error::Storage(format!("{}: {e}", path.display())))?);
                    files.insert(loc.archive, f.clone());
                    f
                }
            }
        };
        let size = loc.size as usize;
        let raw = read_at(&file, loc.offset as u64, size)?;
        if raw.len() != size {
            return Err(Error::Corrupt("archive entry past the end of its data file"));
        }
        // 30-byte local header: reversed ekey hash, size, flags, checksums.
        if raw.len() < 30 {
            return Err(Error::Corrupt("archive entry too short"));
        }
        blte_decode(&raw[30..])
    }
}

fn read_indices(dir: &Path) -> Result<HashMap<[u8; 9], Location>> {
    // One index per bucket; the highest version is current.
    let mut latest: HashMap<u8, (u32, PathBuf)> = HashMap::new();
    for e in std::fs::read_dir(dir).map_err(|e| Error::Storage(format!("{}: {e}", dir.display())))? {
        let path = e?.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else { continue };
        let Some(stem) = name.strip_suffix(".idx") else { continue };
        if stem.len() != 10 || !stem.is_ascii() {
            continue;
        }
        let (Ok(bucket), Ok(version)) = (u8::from_str_radix(&stem[..2], 16), u32::from_str_radix(&stem[2..], 16)) else {
            continue;
        };
        if latest.get(&bucket).is_none_or(|(v, _)| version > *v) {
            latest.insert(bucket, (version, path));
        }
    }
    if latest.is_empty() {
        return Err(Error::Storage(format!("no .idx files in {}", dir.display())));
    }
    let mut index = HashMap::new();
    for (_, path) in latest.values() {
        let d = std::fs::read(path)?;
        read_index(&d, &mut index).map_err(|e| Error::Storage(format!("{}: {e}", path.display())))?;
    }
    Ok(index)
}

/// Adds one `.idx` file's entries to `index`; first entry for a key wins.
fn read_index(d: &[u8], index: &mut HashMap<[u8; 9], Location>) -> std::result::Result<(), &'static str> {
    let u32le = |o: usize| -> Option<usize> { Some(u32::from_le_bytes(d.get(o..o.checked_add(4)?)?.try_into().ok()?) as usize) };
    let header_len = u32le(0).ok_or("truncated index")?;
    let h = 8;
    let header = d.get(h..h + 8).filter(|_| d.len() >= h + header_len).ok_or("truncated index")?;
    if u16::from_le_bytes([header[0], header[1]]) != 7 {
        return Err("unsupported index version");
    }
    let (size_len, offset_len, key_len, offset_bits) = (header[4] as usize, header[5] as usize, header[6] as usize, header[7] as u32);
    // Five offset bytes hold the archive number above the offset: more than 40 bits of offset leave no archive.
    if key_len != 9 || size_len != 4 || offset_len != 5 || offset_bits > 40 {
        return Err("unexpected index layout");
    }
    let entries_at = (h + header_len).div_ceil(16) * 16;
    let entries_len = u32le(entries_at).ok_or("index entries missing")?;
    let start = entries_at + 8;
    let entry = key_len + offset_len + size_len;
    let entries = d.get(start..start.saturating_add(entries_len).min(d.len())).ok_or("index entries missing")?;
    for e in entries.chunks_exact(entry) {
        let key: [u8; 9] = e[..9].try_into().unwrap();
        let packed = e[9..14].iter().fold(0u64, |a, &b| (a << 8) | b as u64);
        let loc = Location {
            archive: (packed >> offset_bits) as u16,
            offset: (packed & ((1u64 << offset_bits) - 1)) as u32,
            size: u32::from_le_bytes(e[14..18].try_into().unwrap()),
        };
        index.entry(key).or_insert(loc);
    }
    Ok(())
}

/// Up to `size` bytes of `file` from `offset`, fewer where the file ends first. A positional read: it doesn't use the
/// file's cursor, so several threads read one shared file at once.
fn read_at(file: &File, offset: u64, size: usize) -> std::io::Result<Vec<u8>> {
    // The size comes from the index: reserve what a real entry needs and let the read show whether the data file
    // really holds that much.
    let mut buf = Vec::with_capacity(size.min(INITIAL_CAPACITY));
    let mut chunk = vec![0u8; size.min(256 << 10)];
    while buf.len() < size {
        let want = (size - buf.len()).min(chunk.len());
        match read_once_at(file, &mut chunk[..want], offset + buf.len() as u64) {
            Ok(0) => break,
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
    Ok(buf)
}

#[cfg(unix)]
fn read_once_at(file: &File, buf: &mut [u8], offset: u64) -> std::io::Result<usize> {
    std::os::unix::fs::FileExt::read_at(file, buf, offset)
}

#[cfg(windows)]
fn read_once_at(file: &File, buf: &mut [u8], offset: u64) -> std::io::Result<usize> {
    // Moves the file's cursor too, which nothing here uses.
    std::os::windows::fs::FileExt::seek_read(file, buf, offset)
}

/// The most any buffer reserves up front from a size the storage claims; it grows past this only
/// as data really arrives.
const INITIAL_CAPACITY: usize = 1 << 20;

/// Decodes a BLTE stream (raw, zlib and nested frames).
pub fn blte_decode(d: &[u8]) -> Result<Vec<u8>> {
    blte_decode_at(d, 0)
}

/// How many frames may nest inside each other; real data nests at most once or twice.
const MAX_BLTE_DEPTH: usize = 8;

fn blte_decode_at(d: &[u8], depth: usize) -> Result<Vec<u8>> {
    if depth > MAX_BLTE_DEPTH {
        return Err(Error::Corrupt("BLTE frames nested too deep"));
    }
    if d.len() < 8 || &d[..4] != b"BLTE" {
        return Err(Error::Corrupt("missing BLTE signature"));
    }
    let header_size = u32::from_be_bytes(d[4..8].try_into().unwrap()) as usize;
    let mut out = Vec::new();
    if header_size == 0 {
        decode_chunk(&d[8..], None, &mut out, depth)?;
        return Ok(out);
    }
    if d.len() < 12 {
        return Err(Error::Corrupt("BLTE header truncated"));
    }
    let count = u32::from_be_bytes([0, d[9], d[10], d[11]]) as usize;
    // The chunk entries lie in the header, and the header in the stream: a count that claims more is refused.
    if 12 + count * 24 > header_size.min(d.len()) {
        return Err(Error::Corrupt("BLTE chunk count past the header"));
    }
    let mut p = header_size;
    for i in 0..count {
        let info = 12 + i * 24;
        let comp = u32::from_be_bytes(d[info..info + 4].try_into().unwrap()) as usize;
        let size = u32::from_be_bytes(d[info + 4..info + 8].try_into().unwrap()) as usize;
        let chunk = d.get(p..p + comp).ok_or(Error::Corrupt("BLTE chunk out of range"))?;
        decode_chunk(chunk, Some(size), &mut out, depth)?;
        p += comp;
    }
    Ok(out)
}

/// Largest lone-chunk zlib payload decoded when the chunk header omits an uncompressed size.
const MAX_LONE_CHUNK: usize = 256 << 20;

/// Decodes one chunk onto `out`. `size` is the decoded size the chunk table claims (a lone chunk has
/// none, capped at `MAX_LONE_CHUNK`): a zlib chunk stops one byte past it and is refused, so it can't decode without end.
fn decode_chunk(c: &[u8], size: Option<usize>, out: &mut Vec<u8>, depth: usize) -> Result<()> {
    let (&mode, body) = c.split_first().ok_or(Error::Corrupt("empty BLTE chunk"))?;
    match mode {
        b'N' => out.extend_from_slice(body),
        b'Z' => {
            let before = out.len();
            let cap = size.unwrap_or(MAX_LONE_CHUNK);
            let limit = (cap as u64).saturating_add(1);
            flate2::read::ZlibDecoder::new(body)
                .take(limit)
                .read_to_end(out)
                .map_err(|_| Error::Corrupt("zlib chunk"))?;
            if out.len() - before > cap {
                return Err(Error::Corrupt("zlib chunk decodes past its size"));
            }
        }
        b'F' => out.extend(blte_decode_at(body, depth + 1)?),
        b'E' => return Err(Error::Encrypted),
        m => return Err(Error::Storage(format!("unsupported BLTE chunk mode {:?}", m as char))),
    }
    Ok(())
}

/// The encoding file maps content keys to encoding keys.
fn parse_encoding(d: &[u8]) -> Result<HashMap<CKey, EKey>> {
    if d.len() < 22 || &d[..2] != b"EN" {
        return Err(Error::Corrupt("bad encoding file"));
    }
    let (ckey_len, ekey_len) = (d[3] as usize, d[4] as usize);
    if ckey_len != 16 || ekey_len != 16 {
        return Err(Error::Corrupt("unexpected key sizes in encoding file"));
    }
    let page_size = u16::from_be_bytes([d[5], d[6]]) as usize * 1024;
    if page_size == 0 {
        return Err(Error::Corrupt("encoding file pages of size zero"));
    }
    let page_count = u32::from_be_bytes(d[9..13].try_into().unwrap()) as usize;
    let espec_size = u32::from_be_bytes(d[18..22].try_into().unwrap()) as usize;
    let pages_at = 22 + espec_size + page_count * 32;
    // Only pages the file holds count; the claimed count can be anything.
    let page_count = page_count.min(d.len().saturating_sub(pages_at) / page_size);
    let mut map = HashMap::with_capacity((page_count * 64).min(INITIAL_CAPACITY));
    for page in 0..page_count {
        let base = pages_at + page * page_size;
        let Some(p) = d.get(base..base + page_size) else { break };
        let mut o = 0;
        while o + 22 <= p.len() {
            let keys = p[o] as usize;
            if keys == 0 {
                break;
            }
            let ckey: CKey = p[o + 6..o + 22].try_into().unwrap();
            if let Some(ek) = p.get(o + 22..o + 38) {
                map.insert(ckey, ek.try_into().unwrap());
            }
            o += 22 + keys * 16;
        }
    }
    Ok(map)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn zlib(data: &[u8]) -> Vec<u8> {
        let mut e = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
        e.write_all(data).unwrap();
        e.finish().unwrap()
    }

    #[test]
    fn blte_single_chunk() {
        let mut d = b"BLTE\0\0\0\0N".to_vec();
        d.extend_from_slice(b"hello");
        assert_eq!(blte_decode(&d).unwrap(), b"hello");
    }

    #[test]
    fn blte_multi_chunk() {
        let chunks: Vec<Vec<u8>> = vec![[b"N".as_slice(), b"abc"].concat(), [b"Z".as_slice(), &zlib(b"defdefdef")].concat()];
        let header_size = 12 + 24 * chunks.len();
        let mut d = b"BLTE".to_vec();
        d.extend((header_size as u32).to_be_bytes());
        d.extend([0x0F, 0, 0, chunks.len() as u8]);
        for (c, size) in chunks.iter().zip([3u32, 9]) {
            d.extend((c.len() as u32).to_be_bytes());
            d.extend(size.to_be_bytes()); // decompressed size
            d.extend([0u8; 16]); // checksum (unused)
        }
        for c in &chunks {
            d.extend(c);
        }
        assert_eq!(blte_decode(&d).unwrap(), b"abcdefdefdef");
    }

    /// A frame holding `levels` more frames, innermost holding "hi".
    fn nested(levels: usize) -> Vec<u8> {
        let mut d = [b"BLTE\0\0\0\0N".as_slice(), b"hi"].concat();
        for _ in 0..levels {
            d = [b"BLTE\0\0\0\0F".as_slice(), &d].concat();
        }
        d
    }

    #[test]
    fn blte_nesting_is_limited() {
        assert_eq!(blte_decode(&nested(0)).unwrap(), b"hi");
        assert_eq!(blte_decode(&nested(2)).unwrap(), b"hi");
        assert_eq!(blte_decode(&nested(MAX_BLTE_DEPTH)).unwrap(), b"hi");
        assert!(matches!(blte_decode(&nested(MAX_BLTE_DEPTH + 1)), Err(Error::Corrupt(_))));
        assert!(matches!(blte_decode(&nested(200_000)), Err(Error::Corrupt(_))));
    }

    #[test]
    fn blte_rejects_encrypted() {
        assert!(matches!(blte_decode(b"BLTE\0\0\0\0Exyz"), Err(Error::Encrypted)));
    }

    /// A chunk count that claims more entries than the header holds is refused, not read past the end. The control:
    /// the same stream with the count it really has decodes.
    #[test]
    fn blte_chunk_count_past_the_header() {
        let chunk = [b"N".as_slice(), b"abc"].concat();
        let stream = |count: u8, header_size: u32| {
            let mut d = b"BLTE".to_vec();
            d.extend(header_size.to_be_bytes());
            d.extend([0x0F, 0, 0, count]);
            d.extend((chunk.len() as u32).to_be_bytes());
            d.extend(0u32.to_be_bytes());
            d.extend([0u8; 16]);
            d.extend(&chunk);
            d
        };
        assert_eq!(blte_decode(&stream(1, 36)).unwrap(), b"abc");
        // Two entries claimed, one there: the second entry would lie in the chunk's bytes and past the end.
        assert!(matches!(blte_decode(&stream(2, 36)), Err(Error::Corrupt(_))));
        // The most the 24-bit count can claim.
        let mut huge = stream(1, 36);
        huge[9..12].copy_from_slice(&[0xFF, 0xFF, 0xFF]);
        assert!(matches!(blte_decode(&huge), Err(Error::Corrupt(_))));
        // A header that ends where its first entry would start: the entry isn't there at all.
        let mut bare = b"BLTE".to_vec();
        bare.extend(12u32.to_be_bytes());
        bare.extend([0x0F, 0, 0, 1]);
        assert!(matches!(blte_decode(&bare), Err(Error::Corrupt(_))));
        // Two entries claimed and the stream ends inside the second.
        let mut short = stream(1, 60);
        short[11] = 2;
        short.truncate(40);
        assert!(matches!(blte_decode(&short), Err(Error::Corrupt(_))));
        // A header size that ends before its own entries.
        assert!(matches!(blte_decode(&stream(1, 20)), Err(Error::Corrupt(_))));
    }

    /// A zlib chunk that decodes to far more than the chunk table says is refused once it passes that
    /// size, not decoded to its end. The control: the same chunk with its true size decodes.
    #[test]
    fn blte_zlib_chunk_past_its_size() {
        let body = vec![0u8; 8 << 20];
        let chunk = [b"Z".as_slice(), &zlib(&body)].concat();
        let stream = |size: u32| {
            let mut d = b"BLTE".to_vec();
            d.extend(36u32.to_be_bytes());
            d.extend([0x0F, 0, 0, 1]);
            d.extend((chunk.len() as u32).to_be_bytes());
            d.extend(size.to_be_bytes());
            d.extend([0u8; 16]);
            d.extend(&chunk);
            d
        };
        assert_eq!(blte_decode(&stream(body.len() as u32)).unwrap().len(), body.len());
        assert!(matches!(blte_decode(&stream(4096)), Err(Error::Corrupt(_))));
    }

    #[test]
    fn hex_roundtrip() {
        let k: [u8; 4] = parse_hex("deadBEEF").unwrap();
        assert_eq!(hex(&k), "deadbeef");
    }

    /// Many threads reading entries of one shared data file at once each get their own entry's bytes (the reads are
    /// positional, not a shared cursor's seek and read); an entry the index places past the file's end is refused.
    #[test]
    fn concurrent_reads_of_one_data_file_get_their_own_entries() {
        let dir = std::env::temp_dir().join(format!("w3proj-casc-reads-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("data")).unwrap();
        let mut data = Vec::new();
        let mut index = HashMap::new();
        let payload = |i: usize| vec![b'a' + (i % 26) as u8; 1000 + i * 37];
        for i in 0..64usize {
            let mut entry = vec![0u8; 30];
            entry.extend_from_slice(b"BLTE\0\0\0\0N");
            entry.extend(payload(i));
            let mut key = [0u8; 9];
            key[0] = i as u8;
            index.insert(key, Location { archive: 0, offset: data.len() as u32, size: entry.len() as u32 });
            data.extend(entry);
        }
        let end = data.len() as u32;
        index.insert([0xFF; 9], Location { archive: 0, offset: end - 10, size: 100 });
        std::fs::write(dir.join("data").join("data.000"), &data).unwrap();
        let storage = Storage {
            data_dir: dir.clone(),
            index,
            encoding: HashMap::new(),
            archives: Mutex::new(HashMap::new()),
            build_config: HashMap::new(),
            build: BuildInfo { product: "w3".into(), version: String::new(), build_key: String::new(), active: true },
        };
        std::thread::scope(|s| {
            for t in 0..8usize {
                let storage = &storage;
                s.spawn(move || {
                    for round in 0..50usize {
                        let i = (t * 13 + round * 7) % 64;
                        let mut key = [0u8; 16];
                        key[0] = i as u8;
                        assert_eq!(storage.read_ekey(&key).unwrap(), payload(i), "entry {i}");
                    }
                });
            }
        });
        assert!(matches!(storage.read_ekey(&[0xFF; 16]), Err(Error::Corrupt(_))));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
