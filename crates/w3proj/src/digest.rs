//! MD5 (RFC 1321) and SHA-1 (FIPS 180-4), written from the specifications: what a replay names its map by. A replay of
//! the NetEase platform (`.nwg`) names the map file by its MD5 (`Maps/dz/rpg/<md5>.w3x`), and the current game stores
//! the map file's SHA-1 in every replay's game settings (`replay.rs`). Neither is used for anything secret here: they
//! only tell whether a map file is the one a replay was played on.

use std::io::Read;

/// The 64-byte block both hashes work in, and the padding they share: a 1 bit, zeros, the length in bits (MD5 little-,
/// SHA-1 big-endian).
struct Blocks {
    buf: [u8; 64],
    fill: usize,
    len: u64,
}

impl Blocks {
    fn new() -> Self {
        Blocks { buf: [0; 64], fill: 0, len: 0 }
    }
    fn update(&mut self, mut data: &[u8], mut block: impl FnMut(&[u8; 64])) {
        self.len = self.len.wrapping_add(data.len() as u64);
        while !data.is_empty() {
            let n = (64 - self.fill).min(data.len());
            self.buf[self.fill..self.fill + n].copy_from_slice(&data[..n]);
            self.fill += n;
            data = &data[n..];
            if self.fill == 64 {
                block(&self.buf);
                self.fill = 0;
            }
        }
    }
    fn finish(&mut self, big_endian: bool, mut block: impl FnMut(&[u8; 64])) {
        let bits = self.len.wrapping_mul(8);
        let mut pad = vec![0x80u8];
        let rest = (self.fill + 1) % 64;
        pad.resize(1 + if rest <= 56 { 56 - rest } else { 120 - rest }, 0);
        pad.extend_from_slice(&if big_endian { bits.to_be_bytes() } else { bits.to_le_bytes() });
        let len = self.len;
        self.update(&pad, &mut block);
        self.len = len;
        debug_assert_eq!(self.fill, 0);
    }
}

const MD5_S: [u32; 64] = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16,
    23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

/// floor(abs(sin(i + 1)) * 2^32), as RFC 1321 lists it.
const MD5_K: [u32; 64] = [
    0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501, 0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be,
    0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821, 0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
    0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a, 0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c,
    0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70, 0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
    0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1, 0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1,
    0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
];

pub struct Md5 {
    s: [u32; 4],
    b: Blocks,
}

impl Default for Md5 {
    fn default() -> Self {
        Md5 { s: [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476], b: Blocks::new() }
    }
}

fn md5_block(s: &mut [u32; 4], block: &[u8; 64]) {
    let m: Vec<u32> = block.chunks_exact(4).map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
    let [mut a, mut b, mut c, mut d] = *s;
    for i in 0..64 {
        let (f, g) = match i / 16 {
            0 => ((b & c) | (!b & d), i),
            1 => ((d & b) | (!d & c), (5 * i + 1) % 16),
            2 => (b ^ c ^ d, (3 * i + 5) % 16),
            _ => (c ^ (b | !d), (7 * i) % 16),
        };
        let t = a.wrapping_add(f).wrapping_add(MD5_K[i]).wrapping_add(m[g]);
        a = d;
        d = c;
        c = b;
        b = b.wrapping_add(t.rotate_left(MD5_S[i]));
    }
    for (x, y) in s.iter_mut().zip([a, b, c, d]) {
        *x = x.wrapping_add(y);
    }
}

impl Md5 {
    pub fn update(&mut self, data: &[u8]) {
        let s = &mut self.s;
        self.b.update(data, |blk| md5_block(s, blk));
    }
    pub fn finish(mut self) -> [u8; 16] {
        let s = &mut self.s;
        self.b.finish(false, |blk| md5_block(s, blk));
        let mut out = [0u8; 16];
        for (i, w) in self.s.iter().enumerate() {
            out[i * 4..i * 4 + 4].copy_from_slice(&w.to_le_bytes());
        }
        out
    }
}

pub struct Sha1 {
    s: [u32; 5],
    b: Blocks,
}

impl Default for Sha1 {
    fn default() -> Self {
        Sha1 { s: [0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0], b: Blocks::new() }
    }
}

fn sha1_block(s: &mut [u32; 5], block: &[u8; 64]) {
    let mut w = [0u32; 80];
    for (i, c) in block.chunks_exact(4).enumerate() {
        w[i] = u32::from_be_bytes([c[0], c[1], c[2], c[3]]);
    }
    for i in 16..80 {
        w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
    }
    let [mut a, mut b, mut c, mut d, mut e] = *s;
    for (i, wi) in w.iter().enumerate() {
        let (f, k) = match i / 20 {
            0 => ((b & c) | (!b & d), 0x5A827999),
            1 => (b ^ c ^ d, 0x6ED9EBA1),
            2 => ((b & c) | (b & d) | (c & d), 0x8F1BBCDC),
            _ => (b ^ c ^ d, 0xCA62C1D6u32),
        };
        let t = a.rotate_left(5).wrapping_add(f).wrapping_add(e).wrapping_add(k).wrapping_add(*wi);
        e = d;
        d = c;
        c = b.rotate_left(30);
        b = a;
        a = t;
    }
    for (x, y) in s.iter_mut().zip([a, b, c, d, e]) {
        *x = x.wrapping_add(y);
    }
}

impl Sha1 {
    pub fn update(&mut self, data: &[u8]) {
        let s = &mut self.s;
        self.b.update(data, |blk| sha1_block(s, blk));
    }
    pub fn finish(mut self) -> [u8; 20] {
        let s = &mut self.s;
        self.b.finish(true, |blk| sha1_block(s, blk));
        let mut out = [0u8; 20];
        for (i, w) in self.s.iter().enumerate() {
            out[i * 4..i * 4 + 4].copy_from_slice(&w.to_be_bytes());
        }
        out
    }
}

/// Lower-case hex.
pub fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

pub fn md5(data: &[u8]) -> [u8; 16] {
    let mut h = Md5::default();
    h.update(data);
    h.finish()
}

pub fn sha1(data: &[u8]) -> [u8; 20] {
    let mut h = Sha1::default();
    h.update(data);
    h.finish()
}

/// Both hashes of what `r` gives, read in 1 MiB pieces (a map file can be hundreds of MB).
pub fn md5_sha1(mut r: impl Read) -> std::io::Result<([u8; 16], [u8; 20])> {
    let (mut m, mut s) = (Md5::default(), Sha1::default());
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = match r.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        };
        m.update(&buf[..n]);
        s.update(&buf[..n]);
    }
    Ok((m.finish(), s.finish()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_specifications_test_vectors() {
        assert_eq!(hex(&md5(b"")), "d41d8cd98f00b204e9800998ecf8427e");
        assert_eq!(hex(&md5(b"abc")), "900150983cd24fb0d6963f7d28e17f72");
        assert_eq!(hex(&md5(b"The quick brown fox jumps over the lazy dog")), "9e107d9d372bb6826bd81d3542a419d6");
        assert_eq!(hex(&md5(b"12345678901234567890123456789012345678901234567890123456789012345678901234567890")), "57edf4a22be3c955ac49da2e2107b67a");
        assert_eq!(hex(&sha1(b"")), "da39a3ee5e6b4b0d3255bfef95601890afd80709");
        assert_eq!(hex(&sha1(b"abc")), "a9993e364706816aba3e25717850c26c9cd0d89d");
        assert_eq!(hex(&sha1(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")), "84983e441c3bd26ebaae4aa1f95129e5e54670f1");
        let million = vec![b'a'; 1_000_000];
        assert_eq!(hex(&md5(&million)), "7707d6ae4e027c70eea2a935c2296f21");
        assert_eq!(hex(&sha1(&million)), "34aa973cd4c4daa4f61eeb2bdbad27316534016f");
    }

    #[test]
    fn pieces_give_the_same_as_the_whole_at_every_padding_length() {
        // 55, 56, 63, 64 and 65 bytes are where the padding takes one block or two.
        let data: Vec<u8> = (0..300u32).map(|i| (i * 7 + 3) as u8).collect();
        for len in [0, 1, 55, 56, 57, 63, 64, 65, 119, 120, 128, 300] {
            let d = &data[..len];
            let (m, s) = md5_sha1(std::io::Cursor::new(d)).unwrap();
            assert_eq!((m, s), (md5(d), sha1(d)), "{len}");
            let (mut pm, mut ps) = (Md5::default(), Sha1::default());
            for piece in d.chunks(13) {
                pm.update(piece);
                ps.update(piece);
            }
            assert_eq!((pm.finish(), ps.finish()), (md5(d), sha1(d)), "{len} in pieces");
        }
    }
}
