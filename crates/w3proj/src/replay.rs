//! Warcraft III replays (`.w3g`), as the current game (Reforged, replay version 10100 and newer) writes them: written
//! from the format, no replay library.
//!
//! What a replay holds, and so all this reads: a header, then zlib blocks holding the game's start (players, the map's
//! path, the settings, the slots) and the time slots with each player's actions (orders with their target points or
//! objects, selections, chat, leaving). It holds no unit positions, fights or deaths: those exist only while the game
//! simulates the actions. Orders here are what players asked for, not where units went.
//!
//! Layout (all little-endian):
//! - header (68 bytes): "Warcraft III recorded game\x1A\0", header size, compressed size, header version (1), data
//!   size, block count; sub-header "PX3W" (W3XP), replay version, build, flags (0x8000 multiplayer), length in ms, and
//!   the CRC-32 of the 68 bytes with this field zeroed.
//! - blocks: compressed size, data size (8 KiB), checksum (low half: the CRC-32 of the 12 header bytes with the
//!   checksum zeroed, folded to 16 bits by xor of its halves; high half: the same of the compressed bytes), then a
//!   zlib stream flushed but not finished. The data is the blocks' output cut to the header's data size.
//! - data: 4 bytes, the host's player record, game name, an encoded string (game settings, map path, creator), player
//!   count, game type, language, the other players' records (0x16), Reforged's metadata records (0x38/0x39: protobuf
//!   with battle tags, clans and portraits), the game start record (0x19: slots, seed), then the replay's records.
//!
//! Strangers' files: every length is checked against what is left, a block may decode to its stated size and no more
//! (and that size is capped), and nothing panics. A record whose length can't be known ends the reading there: the
//! report says how far the timeline holds ([`Coverage`]). An action that isn't known ends its player's command block
//! (whose length is stated, so the timeline goes on) and is counted.

use std::collections::{BTreeMap, HashMap};

use serde::Serialize;

/// The oldest replay version read: the replays of the game installed here (10100, 10200) are the ones this is checked
/// on. Older builds (1.32 to 1.36, and classic) are refused, never half-read.
pub const MIN_VERSION: u32 = 10100;
/// The newest replay version this was checked on; a newer one is read, with a warning.
pub const CHECKED_VERSION: u32 = 10200;
const MAGIC: &[u8; 28] = b"Warcraft III recorded game\x1A\0";
const HEADER_SIZE: usize = 68;
/// A block's decoded size: the game writes 8 KiB; anything far over that is a damaged or made-up file.
const MAX_BLOCK: usize = 1 << 20;
/// All the blocks' data together. An hour-long game is about 1 MB.
const MAX_DATA: usize = 64 << 20;
/// The game's base orders (`OrderId` 851971 and up) the layer tells apart.
const ORDER_SMART: u32 = 0x000D_0003;
const ORDER_ATTACK: u32 = 0x000D_000F;
const ORDER_ATTACK_GROUND: u32 = 0x000D_0010;
const ORDER_MOVE: u32 = 0x000D_0012;
const ORDER_PATROL: u32 = 0x000D_0016;
const ORDER_AIMOVE: u32 = 0x000D_0014;
/// An object id with no object (both halves all ones).
const NO_OBJECT: u64 = u64::MAX;

#[derive(Debug, thiserror::Error, PartialEq)]
pub enum ReplayError {
    /// Not a replay, or a damaged one.
    #[error("{0}")]
    Format(String),
    /// A replay of a game build this doesn't read.
    #[error("{0}")]
    Unsupported(String),
}

fn bad<T>(why: impl Into<String>) -> Result<T, ReplayError> {
    Err(ReplayError::Format(why.into()))
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Replay {
    /// The replay version (10100, 10200, ...) and the game's build number.
    pub version: u32,
    pub build: u16,
    pub multiplayer: bool,
    /// The game's length as the header gives it.
    pub length_ms: u32,
    pub game_name: String,
    /// The map's path as the game saw it (e.g. `Maps/Test/WorldEditTestMap.w3x`).
    pub map_path: String,
    pub map_checksum: u32,
    /// The SHA-1 of the map file (lower-case hex), which the current game stores after the creator; None when the
    /// settings don't hold it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub map_sha1: Option<String>,
    pub creator: String,
    pub players: Vec<Player>,
    pub chat: Vec<Chat>,
    pub orders: Vec<Order>,
    pub leaves: Vec<Leave>,
    pub coverage: Coverage,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Player {
    /// The id actions are recorded under.
    pub id: u8,
    pub name: String,
    /// The slot's index in the game start record.
    pub slot: u8,
    pub team: u8,
    /// The player colour (0 red, 1 blue, ...).
    pub color: u8,
    /// "human", "orc", "nightelf", "undead", "random", or "unknown".
    pub race: String,
    pub computer: bool,
    /// On the observers' team.
    pub observer: bool,
    /// From Reforged's metadata, when the replay has it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clan: Option<String>,
    /// All actions read for this player, orders, selections and the rest.
    pub actions: u32,
    /// Orders with a target point (the ones the layer draws).
    pub orders: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub left_ms: Option<u32>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Chat {
    pub time_ms: u32,
    pub player: u8,
    /// "all", "allies", "observers", "private", or "lobby" (said before the game started).
    pub to: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Order {
    pub time_ms: u32,
    pub player: u8,
    /// "move", "attackMove", "attack", "smart" (a right-click on an object), "build", "ability".
    pub kind: &'static str,
    /// The order's id (851986 is move); for a build, the unit's raw code in `unit`.
    pub order_id: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    pub x: f32,
    pub y: f32,
    /// Ordered onto an object (a unit, an item), whose position at the time is `x`, `y`.
    pub on_object: bool,
    /// The player's selection when the order was given: orders with the same number went to the same units, as far
    /// as the replay's selections tell. 0: not known (nothing selected that the replay names).
    pub selection: u32,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Leave {
    pub time_ms: u32,
    pub player: u8,
    pub reason: u32,
    pub result: u32,
}

/// How much of the replay's data was read, and how far the timeline holds.
#[derive(Debug, Clone, Serialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Coverage {
    /// The replay's data after the game start record (its records), padding left out.
    pub data_bytes: usize,
    pub parsed_bytes: usize,
    pub unparsed_bytes: usize,
    /// Players' command blocks cut short at an action that isn't known (the rest of the block is unparsed).
    pub cut_blocks: u32,
    /// Command blocks read whole.
    pub whole_blocks: u32,
    /// The actions that cut a block, by id (hex), and how often.
    pub unknown_actions: BTreeMap<String, u32>,
    /// The time up to which every record was read: the game's length unless a record of unknown length ended the
    /// reading, after which nothing (orders, chat, leaves) is known.
    pub trusted_ms: u32,
    /// Why the reading ended early, if it did.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stopped: Option<String>,
}

/// A cursor over bytes: each read checks what is left.
struct Cur<'a> {
    b: &'a [u8],
    at: usize,
}

impl<'a> Cur<'a> {
    fn new(b: &'a [u8]) -> Self {
        Cur { b, at: 0 }
    }
    fn left(&self) -> usize {
        self.b.len() - self.at
    }
    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        if n > self.left() {
            return None;
        }
        let s = &self.b[self.at..self.at + n];
        self.at += n;
        Some(s)
    }
    fn u8(&mut self) -> Option<u8> {
        self.take(1).map(|s| s[0])
    }
    fn u16(&mut self) -> Option<u16> {
        self.take(2).map(|s| u16::from_le_bytes([s[0], s[1]]))
    }
    fn u32(&mut self) -> Option<u32> {
        self.take(4).map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
    }
    fn u64(&mut self) -> Option<u64> {
        self.take(8).map(|s| u64::from_le_bytes(s.try_into().unwrap_or([0; 8])))
    }
    fn f32(&mut self) -> Option<f32> {
        self.u32().map(f32::from_bits)
    }
    fn peek(&self) -> Option<u8> {
        self.b.get(self.at).copied()
    }
    /// A zero-terminated string (the zero is read too).
    fn cstr(&mut self) -> Option<&'a [u8]> {
        let rest = &self.b[self.at..];
        let n = rest.iter().position(|&c| c == 0)?;
        self.at += n + 1;
        Some(&rest[..n])
    }
}

fn text(b: &[u8]) -> String {
    String::from_utf8_lossy(b).into_owned()
}

fn crc32(parts: &[&[u8]]) -> u32 {
    let mut c = flate2::Crc::new();
    for p in parts {
        c.update(p);
    }
    c.sum()
}

fn fold(x: u32) -> u32 {
    (x ^ (x >> 16)) & 0xffff
}

/// The replay version as people know the game: 10036 is 1.36; 10100 and on are just numbers.
pub fn version_name(version: u32) -> String {
    if (10000..10100).contains(&version) {
        format!("{version} (game 1.{})", version - 10000)
    } else {
        version.to_string()
    }
}

/// The header's fields this reads.
struct Header {
    data_size: usize,
    blocks: usize,
    version: u32,
    build: u16,
    flags: u16,
    length_ms: u32,
}

fn header(b: &[u8]) -> Result<Header, ReplayError> {
    if b.len() < MAGIC.len() || &b[..MAGIC.len()] != MAGIC {
        return bad("not a Warcraft III replay (no \"Warcraft III recorded game\" header)");
    }
    let mut c = Cur::new(b);
    c.at = MAGIC.len();
    let short = || ReplayError::Format("the replay's header is cut off".into());
    let header_size = c.u32().ok_or_else(short)? as usize;
    let _compressed = c.u32().ok_or_else(short)?;
    let header_version = c.u32().ok_or_else(short)?;
    if header_version != 1 {
        return Err(ReplayError::Unsupported(format!(
            "this replay has header version {header_version}: it was written by a classic build of the game (1.06 or older), and only replays of the current game (replay version {MIN_VERSION} or newer) are read"
        )));
    }
    let data_size = c.u32().ok_or_else(short)? as usize;
    let blocks = c.u32().ok_or_else(short)? as usize;
    let product = c.take(4).ok_or_else(short)?;
    let version = c.u32().ok_or_else(short)?;
    let build = c.u16().ok_or_else(short)?;
    let flags = c.u16().ok_or_else(short)?;
    let length_ms = c.u32().ok_or_else(short)?;
    let stored_crc = c.u32().ok_or_else(short)?;
    if version < MIN_VERSION {
        return Err(ReplayError::Unsupported(format!(
            "this replay was written by an older build of the game: replay version {}, build {build}. Only replays of the current game (replay version {MIN_VERSION} or newer) are read",
            version_name(version)
        )));
    }
    if product != b"PX3W" {
        return bad(format!("this replay is of {:?}, not The Frozen Throne/Reforged (\"W3XP\")", text(&product.iter().rev().copied().collect::<Vec<_>>())));
    }
    if header_size != HEADER_SIZE {
        return bad(format!("the replay's header says it is {header_size} bytes; the current game's is {HEADER_SIZE}"));
    }
    let mut zeroed = b[..HEADER_SIZE].to_vec();
    zeroed[64..68].fill(0);
    if crc32(&[&zeroed]) != stored_crc {
        return bad("the replay's header checksum doesn't match: the file is damaged");
    }
    if data_size > MAX_DATA {
        return bad(format!("the replay says its data is {data_size} bytes, more than the {MAX_DATA} read"));
    }
    if blocks.saturating_mul(12) > b.len() {
        return bad(format!("the replay says it has {blocks} blocks; the file is too short for that many"));
    }
    Ok(Header { data_size, blocks, version, build, flags, length_ms })
}

/// One block's zlib stream, flushed but not finished, to exactly `size` bytes; more is refused (a bomb), and so is less.
fn inflate(input: &[u8], size: usize, index: usize) -> Result<Vec<u8>, ReplayError> {
    let mut d = flate2::Decompress::new(true);
    // One byte more than allowed: filling it shows the stream would give more.
    let mut out = vec![0u8; size + 1];
    loop {
        let (inp, outp) = (d.total_in() as usize, d.total_out() as usize);
        let status = d
            .decompress(&input[inp..], &mut out[outp..], flate2::FlushDecompress::Sync)
            .map_err(|e| ReplayError::Format(format!("block {index} can't be decompressed: {e}")))?;
        let (inp2, outp2) = (d.total_in() as usize, d.total_out() as usize);
        if outp2 > size {
            return bad(format!("block {index} decodes to more than the {size} bytes its header says"));
        }
        if status == flate2::Status::StreamEnd || inp2 >= input.len() || (inp2 == inp && outp2 == outp) {
            break;
        }
    }
    let n = d.total_out() as usize;
    if n != size {
        return bad(format!("block {index} decodes to {n} bytes; its header says {size}"));
    }
    out.truncate(size);
    Ok(out)
}

/// The replay's data: the blocks decoded and joined, cut to the header's data size.
fn blocks(b: &[u8], h: &Header) -> Result<Vec<u8>, ReplayError> {
    let mut c = Cur::new(b);
    c.at = HEADER_SIZE;
    let mut data = Vec::with_capacity(h.data_size.min(1 << 24));
    for i in 0..h.blocks {
        let head = c.take(12).ok_or_else(|| ReplayError::Format(format!("the replay is cut off: block {i} of {} is missing", h.blocks)))?;
        let csize = u32::from_le_bytes([head[0], head[1], head[2], head[3]]) as usize;
        let size = u32::from_le_bytes([head[4], head[5], head[6], head[7]]) as usize;
        let check = u32::from_le_bytes([head[8], head[9], head[10], head[11]]);
        if size > MAX_BLOCK {
            return bad(format!("block {i} says it holds {size} bytes, more than the {MAX_BLOCK} read"));
        }
        let body = c.take(csize).ok_or_else(|| ReplayError::Format(format!("the replay is cut off in block {i} of {}", h.blocks)))?;
        let mut zeroed = head.to_vec();
        zeroed[8..12].fill(0);
        if fold(crc32(&[&zeroed])) | (fold(crc32(&[body])) << 16) != check {
            return bad(format!("block {i}'s checksum doesn't match: the file is damaged"));
        }
        // The data size (capped) bounds what is decoded: a block past it is refused before it is inflated.
        if data.len() >= h.data_size {
            return bad(format!("the replay has more blocks than its data size ({} bytes) needs", h.data_size));
        }
        data.extend_from_slice(&inflate(body, size, i)?);
    }
    if c.left() != 0 {
        return bad(format!("{} bytes follow the replay's last block", c.left()));
    }
    if h.data_size > data.len() {
        return bad(format!("the replay says its data is {} bytes; its blocks hold {}", h.data_size, data.len()));
    }
    data.truncate(h.data_size);
    Ok(data)
}

/// The settings string: every eighth byte holds, bit by bit, which of the next seven bytes are stored as they are
/// (bit set) and which one more than they are (bit clear), so that no byte is zero.
fn decode_settings(s: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len());
    for chunk in s.chunks(8) {
        let mask = chunk[0];
        for (k, &c) in chunk[1..].iter().enumerate() {
            out.push(if mask & (1 << (k + 1)) == 0 { c.wrapping_sub(1) } else { c });
        }
    }
    out
}

/// A protobuf varint, at most 10 bytes.
fn varint(c: &mut Cur) -> Option<u64> {
    let mut v = 0u64;
    for i in 0..10 {
        let b = c.u8()?;
        v |= u64::from(b & 0x7f) << (7 * i);
        if b & 0x80 == 0 {
            return Some(v);
        }
    }
    None
}

/// Reforged's player metadata (record 0x38/0x39 subtype 3): repeated field 1, each a message with the player's id
/// (field 1), battle tag (2) and clan (3). Fields not known are skipped by their wire type; anything malformed ends
/// the reading of the record (it is extra information).
fn player_metadata(b: &[u8]) -> Vec<(u8, String, String)> {
    let mut out = Vec::new();
    let mut c = Cur::new(b);
    while c.left() > 0 {
        let Some(key) = varint(&mut c) else { break };
        let Some(body) = field(&mut c, key) else { break };
        if key >> 3 != 1 || key & 7 != 2 {
            continue;
        }
        let (mut id, mut tag, mut clan) = (None, String::new(), String::new());
        let mut m = Cur::new(body);
        while m.left() > 0 {
            let Some(k) = varint(&mut m) else { break };
            if k & 7 == 0 {
                let Some(v) = varint(&mut m) else { break };
                if k >> 3 == 1 {
                    id = u8::try_from(v).ok();
                }
                continue;
            }
            let Some(f) = field(&mut m, k) else { break };
            match (k >> 3, k & 7) {
                (2, 2) => tag = text(f),
                (3, 2) => clan = text(f),
                _ => {}
            }
        }
        if let Some(id) = id {
            out.push((id, tag, clan));
        }
    }
    out
}

/// The bytes of a field that isn't a varint (a varint is read and given back empty).
fn field<'a>(c: &mut Cur<'a>, key: u64) -> Option<&'a [u8]> {
    match key & 7 {
        0 => varint(c).map(|_| &[][..]),
        1 => c.take(8),
        2 => {
            let n = usize::try_from(varint(c)?).ok()?;
            c.take(n)
        }
        5 => c.take(4),
        _ => None,
    }
}

fn race_name(flags: u8) -> &'static str {
    match flags & 0x3f {
        0x01 => "human",
        0x02 => "orc",
        0x04 => "nightelf",
        0x08 => "undead",
        0x20 => "random",
        _ => "unknown",
    }
}

/// A unit's raw code, as an order id holds it (the bytes reversed): Some when all four are letters or digits.
fn raw_code(id: u32) -> Option<String> {
    let b = id.to_be_bytes();
    b.iter().all(|c| c.is_ascii_alphanumeric()).then(|| b.iter().map(|&c| c as char).collect())
}

/// Per player, what the replay's selections say is selected, to tell which orders went to the same units.
#[derive(Default)]
struct Selections {
    now: HashMap<u8, Vec<u64>>,
    groups: HashMap<(u8, u8), Vec<u64>>,
    /// Each distinct selection (sorted objects) of a player, and its number.
    ids: HashMap<(u8, Vec<u64>), u32>,
}

impl Selections {
    fn change(&mut self, player: u8, mode: u8, objects: Vec<u64>) {
        let sel = self.now.entry(player).or_default();
        match mode {
            1 => {
                for o in objects {
                    if !sel.contains(&o) {
                        sel.push(o);
                    }
                }
            }
            2 => sel.retain(|o| !objects.contains(o)),
            _ => {}
        }
    }
    fn number(&mut self, player: u8) -> u32 {
        let mut sel = self.now.get(&player).cloned().unwrap_or_default();
        if sel.is_empty() {
            return 0;
        }
        sel.sort_unstable();
        let next = self.ids.len() as u32 + 1;
        *self.ids.entry((player, sel)).or_insert(next)
    }
}

/// What the actions add up to: the orders, each player's counts (actions, orders), the selections, the unknown ids.
#[derive(Default)]
struct Timeline {
    sel: Selections,
    orders: Vec<Order>,
    counts: HashMap<u8, (u32, u32)>,
    unknown: BTreeMap<String, u32>,
}

impl Timeline {
    /// An order with a target point (0x11 to 0x14): flags, order id, 8 unknown bytes, the point, the target object
    /// when `object`, then `skip_after` bytes.
    fn point(&mut self, c: &mut Cur, player: u8, time: u32, skip_after: usize, object: bool) -> Option<()> {
        let _flags = c.u16()?;
        let order_id = c.u32()?;
        c.take(8)?;
        let (x, y) = (c.f32()?, c.f32()?);
        let target = if object { c.u64()? } else { NO_OBJECT };
        c.take(skip_after)?;
        let on_object = target != NO_OBJECT;
        let unit = if order_id >> 16 == 0x000D { None } else { raw_code(order_id) };
        let kind = match order_id {
            _ if unit.is_some() => "build",
            ORDER_SMART if on_object => "smart",
            ORDER_SMART | ORDER_MOVE | ORDER_PATROL | ORDER_AIMOVE => "move",
            ORDER_ATTACK | ORDER_ATTACK_GROUND if on_object => "attack",
            ORDER_ATTACK | ORDER_ATTACK_GROUND => "attackMove",
            _ => "ability",
        };
        // No point (an ability on an object out of sight gives none) or not a place on any map.
        if x.is_finite() && y.is_finite() && x.abs() < 1.0e6 && y.abs() < 1.0e6 && !(x == 0.0 && y == 0.0 && on_object) {
            let selection = self.sel.number(player);
            self.orders.push(Order { time_ms: time, player, kind, order_id, unit, x, y, on_object, selection });
            self.counts.entry(player).or_default().1 += 1;
        }
        Some(())
    }

    /// One action of a player's command block: false when its id isn't known (the rest of the block can't be read),
    /// None when it is longer than what is left.
    fn action(&mut self, c: &mut Cur, player: u8, time: u32) -> Option<bool> {
    let id = c.u8()?;
    let sel = &mut self.sel;
    match id {
        0x01 | 0x02 | 0x04 | 0x05 => {}
        0x03 => drop(c.take(1)?),
        0x06 => drop(c.cstr()?),
        0x07 => drop(c.take(4)?),
        // An ability with no target: flags, order, 8 unknown bytes.
        0x10 => drop(c.take(14)?),
        0x11 => self.point(c, player, time, 0, false)?,
        0x12 => self.point(c, player, time, 0, true)?,
        // Give or drop an item: the target object and the item's object.
        0x13 => self.point(c, player, time, 8, true)?,
        // Two target points: the first is drawn; then an order id, 9 unknown bytes and the second point.
        0x14 => self.point(c, player, time, 21, false)?,
        0x16 | 0x17 => {
            let mode = c.u8()?;
            let n = c.u16()? as usize;
            let mut objects = Vec::with_capacity(n.min(c.left() / 8));
            for _ in 0..n {
                objects.push(c.u64()?);
            }
            if id == 0x16 {
                sel.change(player, mode, objects);
            } else {
                sel.groups.insert((player, mode), objects);
            }
        }
        0x18 => {
            let group = c.u8()?;
            c.take(1)?;
            if let Some(g) = sel.groups.get(&(player, group)).cloned() {
                sel.now.insert(player, g);
            }
        }
        0x19 => drop(c.take(12)?),
        0x1A => {}
        0x1B | 0x1C => drop(c.take(9)?),
        0x1D => drop(c.take(8)?),
        0x1E | 0x1F => drop(c.take(5)?),
        0x20 | 0x22..=0x26 | 0x29..=0x2C | 0x2F..=0x32 => {}
        0x21 => drop(c.take(8)?),
        0x27 | 0x28 | 0x2D => drop(c.take(5)?),
        0x2E => drop(c.take(4)?),
        0x50 => drop(c.take(5)?),
        0x51 => drop(c.take(9)?),
        0x60 => {
            c.take(8)?;
            c.cstr()?;
        }
        0x61 | 0x66 | 0x67 => {}
        0x62 => drop(c.take(12)?),
        0x68 => drop(c.take(12)?),
        0x69 | 0x6A => drop(c.take(16)?),
        // Synced data a map stores (W3MMD and others): three strings and a number.
        0x6B => {
            c.cstr()?;
            c.cstr()?;
            c.cstr()?;
            c.take(4)?;
        }
        0x75 => drop(c.take(1)?),
        // Reforged: data a map syncs (BlzSendSyncData: a prefix and the data, then 4 bytes). Seen in W3Champions'
        // maps' replays (10100), always as its block's last action.
        0x77 => {
            c.cstr()?;
            c.cstr()?;
            c.take(4)?;
        }
        // Reforged: an object (8 bytes), an ability's raw code and an order id or unit raw code (4 each): an order
        // from the command card, seen ahead of a train, research or build order (10100, 10200). No point.
        0x7A => drop(c.take(16)?),
        _ => {
            *self.unknown.entry(format!("0x{id:02X}")).or_default() += 1;
            return Some(false);
        }
    }
    self.counts.entry(player).or_default().0 += 1;
    Some(true)
    }
}

fn cut_start() -> ReplayError {
    ReplayError::Format("the replay's game start is cut off".into())
}

/// A player record (the host's, 0x00, or another's, 0x16): kind, id, name, and extra bytes counted by their first.
fn player_record(c: &mut Cur) -> Result<(u8, String), ReplayError> {
    let _kind = c.u8().ok_or_else(cut_start)?;
    let id = c.u8().ok_or_else(cut_start)?;
    let name = c.cstr().ok_or_else(cut_start)?;
    let extra = c.u8().ok_or_else(cut_start)? as usize;
    c.take(extra).ok_or_else(cut_start)?;
    Ok((id, text(name)))
}

/// The data's start up to the encoded settings: the host's record, the game's name, the settings' span (without
/// its terminating zero) and where the reading goes on after it.
struct LeadIn {
    host: (u8, String),
    game_name: String,
    settings: (usize, usize),
    after: usize,
}

fn lead_in(data: &[u8]) -> Result<LeadIn, ReplayError> {
    let mut c = Cur::new(data);
    c.take(4).ok_or_else(cut_start)?;
    if c.peek() != Some(0x00) {
        return bad("the replay's data doesn't start with the host's player record");
    }
    let host = player_record(&mut c)?;
    let game_name = text(c.cstr().ok_or_else(cut_start)?);
    c.cstr().ok_or_else(cut_start)?;
    let from = c.at;
    let enc = c.cstr().ok_or_else(cut_start)?;
    Ok(LeadIn { host, game_name, settings: (from, from + enc.len()), after: c.at })
}

/// The longest map path [`set_map_path`] writes: the game's own are far shorter (a Windows path is at most 260).
pub const MAX_MAP_PATH: usize = 1024;

/// The replay `b` with the map path in its game settings set to `path`, all else as it was: the data decoded (every
/// checksum and size checked as [`parse`] does), the settings re-encoded, the data cut into 8 KiB blocks again and
/// compressed, the blocks' and the header's sizes and checksums made new. Version, build, flags and length stay.
/// Whether the game plays the result is not known here: it is checked only by this reader.
pub fn set_map_path(b: &[u8], path: &str) -> Result<Vec<u8>, ReplayError> {
    if path.is_empty() || path.len() > MAX_MAP_PATH || path.bytes().any(|c| c == 0) {
        return bad(format!("a map path is 1 to {MAX_MAP_PATH} bytes with no zero byte"));
    }
    let h = header(b)?;
    let data = blocks(b, &h)?;
    let lead = lead_in(&data)?;
    let settings = decode_settings(&data[lead.settings.0..lead.settings.1]);
    let Some(end) = settings.get(13..).and_then(|s| s.iter().position(|&c| c == 0)) else {
        return bad("the replay's game settings are cut off: no map path to change");
    };
    let mut new = settings[..13].to_vec();
    new.extend_from_slice(path.as_bytes());
    new.extend_from_slice(&settings[13 + end..]);
    let mut out = data[..lead.settings.0].to_vec();
    out.extend(write::encode_settings(&new));
    out.extend_from_slice(&data[lead.settings.1..]);
    if out.len() > MAX_DATA {
        return bad(format!("the replay's data would be {} bytes, more than the {MAX_DATA} read", out.len()));
    }
    Ok(write::pack(h.version, h.build, h.flags, h.length_ms, &out))
}

/// The MD5 a map path names its file by (`Maps/dz/rpg/<32 hex digits>.w3x`, as the NetEase platform's replays do),
/// lower case; None for any other name.
pub fn map_name_md5(map_path: &str) -> Option<String> {
    let name = map_path.rsplit(['/', '\\']).next().unwrap_or(map_path);
    let stem = name.rsplit_once('.').map_or(name, |(s, _)| s);
    (stem.len() == 32 && stem.bytes().all(|c| c.is_ascii_hexdigit())).then(|| stem.to_ascii_lowercase())
}

/// A map file's MD5 and SHA-1 (lower-case hex): what a replay may name it by.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct MapHashes {
    pub md5: String,
    pub sha1: String,
}

/// The hashes of the file at `path`: None when there is no file there, Err when there is one that can't be read (a
/// folder, no permission): the two aren't alike, a caller says the second.
pub fn file_hashes(path: &std::path::Path) -> Result<Option<MapHashes>, String> {
    let f = match std::fs::File::open(path) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("{}: {e}", path.display())),
    };
    if !f.metadata().map(|m| m.is_file()).unwrap_or(false) {
        return Err(format!("{}: not a file", path.display()));
    }
    let (m, s) = crate::digest::md5_sha1(std::io::BufReader::new(f)).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(Some(MapHashes { md5: crate::digest::hex(&m), sha1: crate::digest::hex(&s) }))
}

/// Reads a replay. `Err` when it isn't one, is damaged, or is of a build this doesn't read; a record of unknown
/// length after the game started ends the reading with what was read so far, as [`Coverage`] says.
pub fn parse(b: &[u8]) -> Result<Replay, ReplayError> {
    let h = header(b)?;
    let data = blocks(b, &h)?;
    let mut warnings = Vec::new();
    if h.version > CHECKED_VERSION {
        warnings.push(format!("replay version {} is newer than {CHECKED_VERSION}, the newest this was checked on: actions the game added since may cut command blocks short", h.version));
    }
    let short = || ReplayError::Format("the replay's game start is cut off".into());
    let lead = lead_in(&data)?;
    let mut c = Cur::new(&data);
    c.at = lead.after;
    // The host's record, then the others' (0x16).
    let mut names: HashMap<u8, String> = HashMap::new();
    names.insert(lead.host.0, lead.host.1);
    let game_name = lead.game_name;
    let settings = decode_settings(&data[lead.settings.0..lead.settings.1]);
    if settings.len() < 13 {
        return bad("the replay's game settings are cut off");
    }
    let map_checksum = u32::from_le_bytes([settings[9], settings[10], settings[11], settings[12]]);
    let mut s = Cur::new(&settings[13..]);
    let map_path = text(s.cstr().unwrap_or(&settings[13..]));
    let creator = s.cstr().map(text).unwrap_or_default();
    // The current game's: an empty string, then the SHA-1 of the map file (seen in 10200's replays of both kinds).
    let map_sha1 = match (s.cstr(), s.take(20)) {
        (Some([]), Some(h)) => Some(crate::digest::hex(h)),
        _ => None,
    };
    let _player_count = c.u32().ok_or_else(short)?;
    let _game_type = c.u32().ok_or_else(short)?;
    let _language = c.u32().ok_or_else(short)?;
    while c.peek() == Some(0x16) {
        let (id, name) = player_record(&mut c)?;
        names.insert(id, name);
        c.take(4).ok_or_else(short)?;
    }
    let mut clans: HashMap<u8, String> = HashMap::new();
    while matches!(c.peek(), Some(0x38 | 0x39)) {
        c.u8();
        let subtype = c.u8().ok_or_else(short)?;
        let n = c.u32().ok_or_else(short)? as usize;
        let body = c.take(n).ok_or_else(|| ReplayError::Format(format!("the replay's player metadata says it is {n} bytes; fewer are left")))?;
        if subtype == 0x03 {
            for (id, tag, clan) in player_metadata(body) {
                if !tag.is_empty() {
                    names.entry(id).or_insert(tag);
                }
                if !clan.is_empty() {
                    clans.insert(id, clan);
                }
            }
        }
    }
    if c.u8() != Some(0x19) {
        return bad("the replay has no game start record where the player list ends");
    }
    let start_len = c.u16().ok_or_else(short)? as usize;
    let start = c.take(start_len).ok_or_else(short)?;
    let mut sc = Cur::new(start);
    let slots = sc.u8().ok_or_else(short)? as usize;
    let mut players = Vec::new();
    for i in 0..slots {
        let s = sc.take(9).ok_or_else(short)?;
        let (id, status, computer, team, color, race, ai) = (s[0], s[2], s[3] != 0, s[4], s[5], s[6], s[7]);
        if status != 2 {
            continue;
        }
        let name = if computer {
            format!("Computer ({})", ["Easy", "Normal", "Insane"].get(ai as usize).unwrap_or(&"?"))
        } else {
            names.get(&id).cloned().unwrap_or_else(|| format!("Player {id}"))
        };
        players.push(Player {
            id,
            name,
            slot: i as u8,
            team,
            color,
            race: race_name(race).into(),
            computer,
            observer: team >= 24,
            clan: clans.get(&id).cloned(),
            actions: 0,
            orders: 0,
            left_ms: None,
        });
    }
    // The records: a time slot's commands carry the time on; the rest are known by their sizes.
    let body = &data[c.at..];
    let mut r = Cur::new(body);
    let mut time = 0u32;
    let (mut chat, mut leaves) = (Vec::new(), Vec::new());
    let mut tl = Timeline::default();
    let mut cov = Coverage::default();
    let mut end = body.len();
    while r.left() > 0 {
        let at = r.at;
        let Some(id) = r.u8() else { break };
        let ok = match id {
            // Padding to the end of the last block.
            0x00 if body[at..].iter().all(|&b| b == 0) => {
                end = at;
                break;
            }
            0x17 => r.take(13).map(|l| {
                let reason = u32::from_le_bytes([l[0], l[1], l[2], l[3]]);
                let result = u32::from_le_bytes([l[5], l[6], l[7], l[8]]);
                leaves.push(Leave { time_ms: time, player: l[4], reason, result });
            }),
            0x1A..=0x1C => r.take(4).map(drop),
            0x1E | 0x1F => (|| {
                let n = r.u16()? as usize;
                let slot = r.take(n)?;
                let mut s = Cur::new(slot);
                time = time.saturating_add(u32::from(s.u16()?));
                while s.left() > 0 {
                    let player = s.u8()?;
                    let len = s.u16()? as usize;
                    let block = s.take(len)?;
                    let mut a = Cur::new(block);
                    let mut whole = true;
                    while a.left() > 0 {
                        match tl.action(&mut a, player, time) {
                            Some(true) => {}
                            // Unknown, or an action longer than what is left: the rest of this block is not read.
                            _ => {
                                whole = false;
                                break;
                            }
                        }
                    }
                    if whole {
                        cov.whole_blocks += 1;
                    } else {
                        cov.cut_blocks += 1;                        let rest = block.len() - a.at.min(block.len());
                        cov.unparsed_bytes += rest;
                    }
                }
                Some(())
            })(),
            0x20 => (|| {
                let player = r.u8()?;
                let n = r.u16()? as usize;
                let mut m = Cur::new(r.take(n)?);
                let flags = m.u8()?;
                let to = if flags == 0x10 {
                    "lobby".to_string()
                } else {
                    match m.u32()? {
                        0 => "all".into(),
                        1 => "allies".into(),
                        2 => "observers".into(),
                        _ => "private".into(),
                    }
                };
                let said = m.cstr().unwrap_or(&[]);
                chat.push(Chat { time_ms: time, player, to, text: text(said) });
                Some(())
            })(),
            0x22 => (|| {
                let n = r.u8()? as usize;
                r.take(n).map(drop)
            })(),
            0x23 => r.take(10).map(drop),
            0x2F => r.take(8).map(drop),
            _ => None,
        };
        if ok.is_none() {
            let why = if matches!(id, 0x17 | 0x1A..=0x1C | 0x1E | 0x1F | 0x20 | 0x22 | 0x23 | 0x2F) {
                format!("a record (0x{id:02X}) at byte {at} of the replay's records is cut off")
            } else {
                format!("a record of unknown kind (0x{id:02X}) at byte {at} of the replay's records")
            };
            let rest = &body[at..];
            let padding = rest.iter().rev().take_while(|&&b| b == 0).count();
            cov.unparsed_bytes += rest.len() - padding;
            end = body.len() - padding;
            cov.stopped = Some(format!("{why}: nothing after {} is known", clock(time)));
            break;
        }
    }
    cov.unknown_actions = std::mem::take(&mut tl.unknown);
    cov.data_bytes = end;
    cov.parsed_bytes = end.saturating_sub(cov.unparsed_bytes);
    cov.trusted_ms = if cov.stopped.is_some() { time } else { h.length_ms.max(time) };
    for p in &mut players {
        if let Some(&(a, o)) = tl.counts.get(&p.id) {
            p.actions = a;
            p.orders = o;
        }
        p.left_ms = leaves.iter().find(|l| l.player == p.id).map(|l| l.time_ms);
    }
    Ok(Replay {
        version: h.version,
        build: h.build,
        multiplayer: h.flags & 0x8000 != 0,
        length_ms: h.length_ms,
        game_name,
        map_path,
        map_checksum,
        map_sha1,
        creator,
        players,
        chat,
        orders: tl.orders,
        leaves,
        coverage: cov,
        warnings,
    })
}

/// The most replay files one folder reading lists, and the biggest file it reads (a longer game is a few MB).
pub const FOLDER_MAX_FILES: usize = 5000;
pub const FOLDER_MAX_BYTES: u64 = 256 << 20;

/// The extensions of replay files: the game's own (`.w3g`) and the NetEase platform's (`.nwg`, the same layout; its
/// map path names the map file by its MD5).
pub const EXTENSIONS: [&str; 2] = ["w3g", "nwg"];

/// A replay's file name, by its extension (any case).
pub fn is_replay_name(name: &str) -> bool {
    name.rsplit_once('.').is_some_and(|(_, ext)| EXTENSIONS.iter().any(|e| ext.eq_ignore_ascii_case(e)))
}

/// The replay files (`.w3g`, `.nwg`) directly in `dir` (not below it), by name. The one listing the app's "Replay:
/// Open Folder…" and `w3proj replay <folder>` both read through (the TypeScript in
/// app/src/builtin/terrain-viewer/replayfolder.ts).
pub fn folder_list(dir: &std::path::Path) -> Result<Vec<String>, String> {
    let entries = std::fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let mut names = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|e| format!("{}: {e}", dir.display()))?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if !is_replay_name(&name) || !entry.metadata().map(|m| m.is_file()).unwrap_or(false) {
            continue;
        }
        names.push(name);
        if names.len() >= FOLDER_MAX_FILES {
            break;
        }
    }
    names.sort();
    Ok(names)
}

/// One file of a folder: `{"replay": <the replay>}`, or `{"skipped": {"kind": "older" | "unreadable", "message"}}` for
/// what isn't read (a build older than the game's now, or a file that isn't a replay, is damaged, too big or can't be
/// opened). Never an error: a folder read goes on past a file it can't read.
pub fn folder_read(path: &std::path::Path) -> serde_json::Value {
    let skipped = |kind: &str, message: String| serde_json::json!({ "skipped": { "kind": kind, "message": message } });
    let bytes = match std::fs::metadata(path) {
        Ok(m) if m.len() > FOLDER_MAX_BYTES => return skipped("unreadable", format!("the file is {} MiB, above the {} MiB read", m.len() >> 20, FOLDER_MAX_BYTES >> 20)),
        Ok(_) => std::fs::read(path),
        Err(e) => Err(e),
    };
    match bytes {
        Err(e) => skipped("unreadable", e.to_string()),
        Ok(b) => match parse(&b) {
            Ok(r) => serde_json::json!({ "replay": r }),
            Err(ReplayError::Unsupported(m)) => skipped("older", m),
            Err(ReplayError::Format(m)) => skipped("unreadable", m),
        },
    }
}

/// Each map file's hashes for "Replay: Open Folder…" and `w3proj replay <folder>`: `{path, md5, sha1}`, `{path,
/// missing: true}` when there is no file there, `{path, error}` when there is one that can't be read. Never an error.
pub fn map_hashes(paths: &[String]) -> serde_json::Value {
    let one = |p: &String| match file_hashes(std::path::Path::new(p)) {
        Ok(Some(h)) => serde_json::json!({ "path": p, "md5": h.md5, "sha1": h.sha1 }),
        Ok(None) => serde_json::json!({ "path": p, "missing": true }),
        Err(e) => serde_json::json!({ "path": p, "error": e }),
    };
    serde_json::Value::Array(paths.iter().map(one).collect())
}

/// How a replay names this map file, if it does: "md5" (its map path is the file's MD5, as a `.nwg`'s is) or "sha1"
/// (its settings hold the file's SHA-1).
pub fn hash_match(r: &Replay, h: &MapHashes) -> Option<&'static str> {
    if map_name_md5(&r.map_path).is_some_and(|m| m == h.md5) {
        Some("md5")
    } else if r.map_sha1.as_deref() == Some(h.sha1.as_str()) {
        Some("sha1")
    } else {
        None
    }
}

/// What [`convert_file`] did.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Converted {
    /// The map path the input had, and the output's.
    pub from_path: String,
    pub map_path: String,
    pub bytes: usize,
}

/// `input` written to `output` with the map path `map_path` ([`set_map_path`]). The input is read whole first (a
/// replay that doesn't read isn't converted), and so is the output before it is written. The input is never written
/// to, not even with `force`; an output that is there is refused unless `force` (then replaced in one step).
pub fn convert_file(input: &std::path::Path, output: &std::path::Path, map_path: &str, force: bool) -> Result<Converted, String> {
    let at = |p: &std::path::Path, e: &dyn std::fmt::Display| format!("{}: {e}", p.display());
    let size = std::fs::metadata(input).map_err(|e| at(input, &e))?.len();
    if size > FOLDER_MAX_BYTES {
        return Err(at(input, &format!("the file is {} MiB, above the {} MiB read", size >> 20, FOLDER_MAX_BYTES >> 20)));
    }
    let b = std::fs::read(input).map_err(|e| at(input, &e))?;
    let before = parse(&b).map_err(|e| at(input, &e))?;
    let there = match std::fs::symlink_metadata(output) {
        Ok(_) => true,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
        Err(e) => return Err(at(output, &e)),
    };
    if there {
        let same = matches!((std::fs::canonicalize(input), std::fs::canonicalize(output)), (Ok(a), Ok(b)) if a == b);
        if same {
            return Err(at(output, &"that is the replay being converted: the input is never overwritten, write to another file"));
        }
        if !force {
            return Err(at(output, &"the file is there already: pick another name, or replace it on purpose (--force)"));
        }
    }
    let out = set_map_path(&b, map_path).map_err(|e| at(input, &e))?;
    let after = parse(&out).map_err(|e| format!("the converted replay doesn't read back ({e}): nothing was written"))?;
    if after.map_path != map_path {
        return Err("the converted replay reads back with another map path: nothing was written".into());
    }
    if force {
        crate::atomic::write(output, &out).map_err(|e| at(output, &e))?;
    } else {
        use std::io::Write;
        let mut f = std::fs::OpenOptions::new().write(true).create_new(true).open(output).map_err(|e| at(output, &e))?;
        if let Err(e) = f.write_all(&out).and_then(|_| f.sync_all()) {
            drop(f);
            let _ = std::fs::remove_file(output);
            return Err(at(output, &e));
        }
    }
    Ok(Converted { from_path: before.map_path, map_path: map_path.to_string(), bytes: out.len() })
}

/// A time as m:ss (h:mm:ss past an hour).
pub fn clock(ms: u32) -> String {
    let s = ms / 1000;
    if s >= 3600 {
        format!("{}:{:02}:{:02}", s / 3600, s / 60 % 60, s % 60)
    } else {
        format!("{}:{:02}", s / 60, s % 60)
    }
}

/// Writing replays: the same layout `parse` reads. The blocks and the header ([`write::pack`]) are what
/// [`set_map_path`] writes a converted replay with; the rest makes made-up replays from parts for the tests, so a test
/// is a real round trip of the structure.
pub mod write {
    use super::*;

    /// The settings string encoded as the game encodes it (`decode_settings` undone).
    pub fn encode_settings(s: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        for chunk in s.chunks(7) {
            let mut mask = 1u8;
            let mut enc = Vec::new();
            for (k, &c) in chunk.iter().enumerate() {
                if c % 2 == 0 {
                    enc.push(c.wrapping_add(1));
                } else {
                    mask |= 1 << (k + 1);
                    enc.push(c);
                }
            }
            out.push(mask);
            out.extend(enc);
        }
        out
    }

    /// A player as the replay's slots and records give it.
    pub struct Slot<'a> {
        pub id: u8,
        pub name: &'a str,
        pub team: u8,
        pub color: u8,
        pub race: u8,
        pub computer: bool,
    }

    /// The data before the records: host record (the first slot that isn't a computer), settings with `map_path`,
    /// the other players, a metadata record, the game start record.
    pub fn game_start(map_path: &str, slots: &[Slot]) -> Vec<u8> {
        game_start_hashed(map_path, None, slots)
    }

    /// As [`game_start`], the settings ending as the current game's do when `sha1` is given: after the creator an
    /// empty string and the map file's SHA-1.
    pub fn game_start_hashed(map_path: &str, sha1: Option<[u8; 20]>, slots: &[Slot]) -> Vec<u8> {
        let mut d = vec![0x10, 0x01, 0, 0];
        let humans: Vec<&Slot> = slots.iter().filter(|s| !s.computer).collect();
        let record = |d: &mut Vec<u8>, kind: u8, s: &Slot| {
            d.push(kind);
            d.push(s.id);
            d.extend_from_slice(s.name.as_bytes());
            d.push(0);
            d.extend_from_slice(&[2, 0, 0]);
        };
        if let Some(host) = humans.first() {
            record(&mut d, 0x00, host);
        }
        d.extend_from_slice(b"Test Game\0\0");
        let mut settings = vec![2, 0x48, 6, 0, 0, 0x34, 0, 0x34, 0, 0x11, 0x22, 0x33, 0x44];
        settings.extend_from_slice(map_path.as_bytes());
        settings.push(0);
        settings.extend_from_slice(b"Tester\0");
        if let Some(h) = sha1 {
            settings.push(0);
            settings.extend_from_slice(&h);
        }
        d.extend(encode_settings(&settings));
        d.push(0);
        for v in [slots.len() as u32, 0x0041_2001, 0] {
            d.extend_from_slice(&v.to_le_bytes());
        }
        for s in humans.iter().skip(1) {
            record(&mut d, 0x16, s);
            d.extend_from_slice(&[0; 4]);
        }
        // Reforged's metadata: the players' battle tags (field 2) and a clan (field 3) for the host.
        let mut meta = Vec::new();
        for (i, s) in humans.iter().enumerate() {
            let mut m = vec![0x08, s.id, 0x12, s.name.len() as u8];
            m.extend_from_slice(s.name.as_bytes());
            if i == 0 {
                m.extend_from_slice(&[0x1a, 3]);
                m.extend_from_slice(b"CLN");
            }
            m.extend_from_slice(&[0x28, 0x14]);
            meta.push(0x0a);
            meta.push(m.len() as u8);
            meta.extend(m);
        }
        d.extend_from_slice(&[0x38, 0x04, 0, 0, 0, 0, 0x38, 0x03]);
        d.extend_from_slice(&(meta.len() as u32).to_le_bytes());
        d.extend(meta);
        let mut start = vec![slots.len() as u8];
        for s in slots {
            start.extend_from_slice(&[s.id, 100, 2, s.computer as u8, s.team, s.color, s.race, 1, 100]);
        }
        start.extend_from_slice(&[1, 2, 3, 4, 0, slots.len() as u8]);
        d.push(0x19);
        d.extend_from_slice(&(start.len() as u16).to_le_bytes());
        d.extend(start);
        d.extend_from_slice(&[0x1A, 1, 0, 0, 0, 0x1B, 1, 0, 0, 0, 0x1C, 1, 0, 0, 0]);
        d
    }

    /// A time slot record: `ms` on, and each player's action block.
    pub fn time_slot(ms: u16, commands: &[(u8, Vec<u8>)]) -> Vec<u8> {
        let mut s = ms.to_le_bytes().to_vec();
        for (player, actions) in commands {
            s.push(*player);
            s.extend_from_slice(&(actions.len() as u16).to_le_bytes());
            s.extend_from_slice(actions);
        }
        let mut r = vec![0x1F];
        r.extend_from_slice(&(s.len() as u16).to_le_bytes());
        r.extend(s);
        r
    }

    /// An order with a target point (0x11), or on an object (0x12; `object` None: on the ground, as a right-click on the
    /// ground is recorded).
    pub fn point_order(order_id: u32, x: f32, y: f32, object: Option<Option<u64>>) -> Vec<u8> {
        let mut a = vec![if object.is_some() { 0x12 } else { 0x11 }, 0, 0];
        a.extend_from_slice(&order_id.to_le_bytes());
        a.extend_from_slice(&[0xff; 8]);
        a.extend_from_slice(&x.to_le_bytes());
        a.extend_from_slice(&y.to_le_bytes());
        if let Some(o) = object {
            a.extend_from_slice(&o.unwrap_or(u64::MAX).to_le_bytes());
        }
        a
    }

    /// A selection change (0x16): mode 1 adds, 2 removes.
    pub fn select(mode: u8, objects: &[u64]) -> Vec<u8> {
        let mut a = vec![0x16, mode];
        a.extend_from_slice(&(objects.len() as u16).to_le_bytes());
        for o in objects {
            a.extend_from_slice(&o.to_le_bytes());
        }
        a
    }

    pub fn chat(player: u8, mode: u32, text: &str) -> Vec<u8> {
        let mut m = vec![0x20];
        m.extend_from_slice(&mode.to_le_bytes());
        m.extend_from_slice(text.as_bytes());
        m.push(0);
        let mut r = vec![0x20, player];
        r.extend_from_slice(&(m.len() as u16).to_le_bytes());
        r.extend(m);
        r
    }

    pub fn leave(player: u8, reason: u32) -> Vec<u8> {
        let mut r = vec![0x17];
        r.extend_from_slice(&reason.to_le_bytes());
        r.push(player);
        r.extend_from_slice(&9u32.to_le_bytes());
        r.extend_from_slice(&0u32.to_le_bytes());
        r
    }

    /// A block's zlib stream as the game writes it: flushed, not finished.
    pub fn deflate_flushed(data: &[u8]) -> Vec<u8> {
        let mut c = flate2::Compress::new(flate2::Compression::default(), true);
        let mut out = Vec::with_capacity(data.len() + 64);
        loop {
            let done = c.total_in() as usize;
            out.reserve(1024);
            c.compress_vec(&data[done..], &mut out, flate2::FlushCompress::Sync).expect("deflate");
            if c.total_in() as usize >= data.len() && out.capacity() > out.len() {
                break;
            }
        }
        out
    }

    /// One block: header (with its checksum) and compressed bytes.
    pub fn block(data: &[u8], compressed: &[u8]) -> Vec<u8> {
        let mut head = Vec::with_capacity(12);
        head.extend_from_slice(&(compressed.len() as u32).to_le_bytes());
        head.extend_from_slice(&(data.len() as u32).to_le_bytes());
        head.extend_from_slice(&[0; 4]);
        let check = fold(crc32(&[&head])) | (fold(crc32(&[compressed])) << 16);
        head[8..12].copy_from_slice(&check.to_le_bytes());
        head.extend_from_slice(compressed);
        head
    }

    /// A whole multiplayer replay of `data` (as [`pack`]).
    pub fn replay(version: u32, build: u16, length_ms: u32, data: &[u8]) -> Vec<u8> {
        pack(version, build, 0x8000, length_ms, data)
    }

    /// A whole replay: `data` cut into 8 KiB blocks (the last padded with zeros, as the game pads it), each compressed
    /// and with its checksums, behind the header with its sizes and checksum. `data` is at most the reader's 64 MiB.
    pub fn pack(version: u32, build: u16, flags: u16, length_ms: u32, data: &[u8]) -> Vec<u8> {
        let mut blocks = Vec::new();
        let mut n = 0u32;
        for chunk in data.chunks(8192) {
            let mut padded = chunk.to_vec();
            padded.resize(8192, 0);
            blocks.extend(block(&padded, &deflate_flushed(&padded)));
            n += 1;
        }
        header_with(version, build, flags, length_ms, data.len() as u32, n, &blocks)
    }

    /// The header of a multiplayer replay for these blocks, its checksum made.
    pub fn header_for(version: u32, build: u16, length_ms: u32, data_size: u32, blocks: u32, body: &[u8]) -> Vec<u8> {
        header_with(version, build, 0x8000, length_ms, data_size, blocks, body)
    }

    fn header_with(version: u32, build: u16, flags: u16, length_ms: u32, data_size: u32, blocks: u32, body: &[u8]) -> Vec<u8> {
        let mut h = MAGIC.to_vec();
        for v in [HEADER_SIZE as u32, (HEADER_SIZE + body.len()) as u32, 1, data_size, blocks] {
            h.extend_from_slice(&v.to_le_bytes());
        }
        h.extend_from_slice(b"PX3W");
        h.extend_from_slice(&version.to_le_bytes());
        h.extend_from_slice(&build.to_le_bytes());
        h.extend_from_slice(&flags.to_le_bytes());
        h.extend_from_slice(&length_ms.to_le_bytes());
        h.extend_from_slice(&[0; 4]);
        let crc = crc32(&[&h]);
        h[64..68].copy_from_slice(&crc.to_le_bytes());
        h.extend_from_slice(body);
        h
    }

    /// A small made-up game of two players and a computer on `map_path`: orders, selections, chat, a leave.
    pub fn sample(map_path: &str) -> Vec<u8> {
        let slots = [
            Slot { id: 1, name: "Alice#1111", team: 0, color: 0, race: 0x41, computer: false },
            Slot { id: 2, name: "Bob#2222", team: 1, color: 1, race: 0x42, computer: false },
            Slot { id: 3, name: "", team: 1, color: 2, race: 0x48, computer: true },
        ];
        let mut d = game_start(map_path, &slots);
        d.extend(chat(1, 0, "gl hf"));
        // Alice selects a footman, moves it twice, then attack-moves; selects another and builds.
        let foot = 0x0000_0540_0000_0540u64;
        let peon = 0x0000_0600_0000_0600u64;
        let mut a1 = select(1, &[foot]);
        a1.extend(point_order(ORDER_SMART, -512.0, 256.0, Some(None)));
        d.extend(time_slot(1000, &[(1, a1)]));
        d.extend(time_slot(1000, &[(1, point_order(ORDER_MOVE, -256.0, 512.0, None)), (2, point_order(ORDER_ATTACK, 640.0, 640.0, None))]));
        let mut a3 = point_order(ORDER_ATTACK, 0.0, 768.0, None);
        a3.extend(select(2, &[foot]));
        a3.extend(select(1, &[peon]));
        a3.extend(point_order(u32::from_be_bytes(*b"hbar"), 1024.0, -1024.0, None));
        d.extend(time_slot(2000, &[(1, a3)]));
        d.extend(time_slot(1000, &[(2, point_order(ORDER_ATTACK, 800.0, 100.0, Some(Some(0x77))))]));
        d.extend(chat(2, 1, "push mid"));
        d.extend(time_slot(5000, &[]));
        d.extend(leave(2, 1));
        replay(CHECKED_VERSION, 7003, 10_000, &d)
    }
}

#[cfg(test)]
mod tests {
    use super::write::*;
    use super::*;

    const MAP: &str = "Maps/Test/WorldEditTestMap.w3x";

    #[test]
    fn a_made_up_game_reads_back() {
        let r = parse(&sample(MAP)).unwrap();
        assert_eq!((r.version, r.build, r.length_ms, r.multiplayer), (10200, 7003, 10_000, true));
        assert_eq!(r.map_path, MAP);
        assert_eq!(r.creator, "Tester");
        assert_eq!(r.map_checksum, 0x4433_2211);
        let names: Vec<_> = r.players.iter().map(|p| (p.id, p.name.as_str(), p.race.as_str(), p.team, p.color)).collect();
        assert_eq!(names, vec![(1, "Alice#1111", "human", 0, 0), (2, "Bob#2222", "orc", 1, 1), (3, "Computer (Normal)", "undead", 1, 2)]);
        assert_eq!(r.players[0].clan.as_deref(), Some("CLN"));
        let kinds: Vec<_> = r.orders.iter().map(|o| (o.time_ms, o.player, o.kind, o.selection)).collect();
        assert_eq!(kinds, vec![(1000, 1, "move", 1), (2000, 1, "move", 1), (2000, 2, "attackMove", 0), (4000, 1, "attackMove", 1), (4000, 1, "build", 2), (5000, 2, "attack", 0)]);
        assert_eq!(r.orders[4].unit.as_deref(), Some("hbar"));
        assert_eq!((r.orders[4].x, r.orders[4].y), (1024.0, -1024.0));
        assert!(r.orders[5].on_object);
        assert_eq!((r.players[0].actions, r.players[0].orders), (7, 4));
        assert_eq!(r.chat.iter().map(|c| (c.time_ms, c.player, c.to.as_str(), c.text.as_str())).collect::<Vec<_>>(), vec![(0, 1, "all", "gl hf"), (5000, 2, "allies", "push mid")]);
        assert_eq!(r.players[1].left_ms, Some(10_000));
        assert_eq!(r.coverage.unparsed_bytes, 0);
        assert_eq!(r.coverage.stopped, None);
        assert_eq!(r.coverage.whole_blocks, 5);
        assert_eq!(r.coverage.parsed_bytes, r.coverage.data_bytes);
        assert!(r.warnings.is_empty());
    }

    #[test]
    fn settings_encode_and_decode() {
        let s: Vec<u8> = (0..=255u8).chain(0..20).collect();
        let enc = encode_settings(&s);
        assert!(!enc.contains(&0), "the encoded string has no zero byte");
        assert_eq!(decode_settings(&enc), s);
    }

    /// The data before the records and some records, as `sample` makes them, for tests that change the records.
    fn with_records(records: &[u8]) -> Vec<u8> {
        let slots = [Slot { id: 1, name: "A", team: 0, color: 0, race: 1, computer: false }];
        let mut d = game_start(MAP, &slots);
        d.extend_from_slice(records);
        replay(CHECKED_VERSION, 7003, 3000, &d)
    }

    #[test]
    fn an_unknown_action_cuts_its_block_and_the_timeline_goes_on() {
        let mut block = point_order(ORDER_MOVE, 1.0, 2.0, None);
        block.extend_from_slice(&[0xEE, 1, 2, 3]);
        let mut recs = time_slot(500, &[(1, block)]);
        recs.extend(time_slot(500, &[(1, point_order(ORDER_MOVE, 3.0, 4.0, None))]));
        let r = parse(&with_records(&recs)).unwrap();
        assert_eq!(r.orders.len(), 2, "the order before the unknown action and the next slot's are read");
        assert_eq!(r.orders[1].time_ms, 1000);
        assert_eq!(r.coverage.cut_blocks, 1);
        assert_eq!(r.coverage.unparsed_bytes, 3, "the bytes after the unknown id");
        assert_eq!(r.coverage.unknown_actions.get("0xEE"), Some(&1));
        assert_eq!(r.coverage.stopped, None);
        assert_eq!(r.coverage.trusted_ms, 3000);
    }

    #[test]
    fn an_unknown_record_stops_the_reading_and_says_where() {
        let mut recs = time_slot(700, &[(1, point_order(ORDER_MOVE, 1.0, 2.0, None))]);
        recs.extend_from_slice(&[0x99, 5, 5, 5, 5]);
        recs.extend(time_slot(700, &[(1, point_order(ORDER_MOVE, 3.0, 4.0, None))]));
        let r = parse(&with_records(&recs)).unwrap();
        assert_eq!(r.orders.len(), 1);
        assert_eq!(r.coverage.trusted_ms, 700);
        assert!(r.coverage.stopped.as_deref().unwrap().contains("0x99"), "{:?}", r.coverage.stopped);
        let after = 5 + time_slot(700, &[(1, point_order(ORDER_MOVE, 3.0, 4.0, None))]).len();
        assert_eq!(r.coverage.unparsed_bytes, after);
        assert_eq!(r.coverage.parsed_bytes + after, r.coverage.data_bytes);
    }

    #[test]
    fn older_builds_are_refused_naming_their_version() {
        let mut b = sample(MAP);
        b[0x34..0x38].copy_from_slice(&10036u32.to_le_bytes());
        let e = parse(&b).unwrap_err();
        assert!(matches!(e, ReplayError::Unsupported(_)), "{e}");
        assert!(e.to_string().contains("10036 (game 1.36)"), "{e}");
        let mut classic = sample(MAP);
        classic[0x24..0x28].copy_from_slice(&0u32.to_le_bytes());
        assert!(matches!(parse(&classic), Err(ReplayError::Unsupported(_))));
    }

    #[test]
    fn a_newer_version_reads_with_a_warning() {
        let mut d = game_start(MAP, &[Slot { id: 1, name: "A", team: 0, color: 0, race: 1, computer: false }]);
        d.extend(time_slot(100, &[]));
        let r = parse(&replay(CHECKED_VERSION + 100, 8000, 100, &d)).unwrap();
        assert_eq!(r.warnings.len(), 1);
    }

    #[test]
    fn more_than_8_kib_of_data_reads_across_blocks() {
        let mut recs = Vec::new();
        for i in 0..400 {
            recs.extend(time_slot(100, &[(1, point_order(ORDER_MOVE, i as f32, 0.0, None))]));
        }
        let b = with_records(&recs);
        let r = parse(&b).unwrap();
        assert_eq!(r.orders.len(), 400);
        assert_eq!(r.orders[399].x, 399.0);
        assert_eq!(r.coverage.unparsed_bytes, 0);
        assert!(u32::from_le_bytes(b[0x2c..0x30].try_into().unwrap()) >= 2, "the data spans several blocks");
    }

    /// A made-up replay as the NetEase platform writes one: the map file named by its MD5 with forward slashes, the
    /// map's SHA-1 after the creator; and orders, chat and a leave as `sample`'s.
    fn nwg_style(map_bytes: &[u8]) -> Vec<u8> {
        let path = format!("Maps/dz/rpg/{}.w3x", crate::digest::hex(&crate::digest::md5(map_bytes)).to_uppercase());
        let slots = [Slot { id: 1, name: "A", team: 0, color: 0, race: 1, computer: false }, Slot { id: 2, name: "B", team: 1, color: 1, race: 2, computer: false }];
        let mut d = game_start_hashed(&path, Some(crate::digest::sha1(map_bytes)), &slots);
        d.extend(time_slot(1000, &[(1, point_order(ORDER_MOVE, 5.0, 6.0, None))]));
        d.extend(chat(2, 0, "hi"));
        d.extend(time_slot(1000, &[(2, point_order(ORDER_ATTACK, -5.0, 6.0, None))]));
        d.extend(leave(2, 1));
        pack(CHECKED_VERSION, 7003, 0x8000, 2000, &d)
    }

    #[test]
    fn a_netease_replay_names_its_map_by_md5_and_holds_its_sha1() {
        let map = b"a made-up map file";
        let r = parse(&nwg_style(map)).unwrap();
        let md5 = crate::digest::hex(&crate::digest::md5(map));
        assert_eq!(map_name_md5(&r.map_path), Some(md5.clone()));
        assert!(r.map_path.starts_with("Maps/dz/rpg/"), "{}", r.map_path);
        assert_eq!(r.map_sha1, Some(crate::digest::hex(&crate::digest::sha1(map))));
        assert_eq!(r.creator, "Tester");
        assert_eq!((r.orders.len(), r.chat.len(), r.coverage.unparsed_bytes), (2, 1, 0));
        // No hash after the creator: none read.
        assert_eq!(parse(&sample(MAP)).unwrap().map_sha1, None);
        assert_eq!(map_name_md5(MAP), None);
        assert_eq!(map_name_md5(&format!("maps\\x\\{}.W3X", md5.to_uppercase())), Some(md5.clone()));
        assert_eq!(map_name_md5(&format!("{}.w3x", &md5[1..])), None, "31 digits");
        assert_eq!(map_name_md5(&format!("{}.w3x", md5.replace(|c: char| c.is_ascii_digit(), "g"))), None, "not hex");
    }

    #[test]
    fn converting_changes_only_the_map_path_and_back_gives_the_same_data() {
        let map = b"a made-up map file";
        let nwg = nwg_style(map);
        let before = parse(&nwg).unwrap();
        let w3g = set_map_path(&nwg, "maps\\Tidal\\Somewhere.w3x").unwrap();
        // The reader checks every block's and the header's checksum and size: the output reads whole.
        let after = parse(&w3g).unwrap();
        assert_eq!(after.map_path, "maps\\Tidal\\Somewhere.w3x");
        assert_eq!(Replay { map_path: before.map_path.clone(), ..after.clone() }, before, "all but the path is the same");
        assert_eq!(w3g[0x30..0x40], nwg[0x30..0x40], "version, build, flags and length kept");
        let back = set_map_path(&w3g, &before.map_path).unwrap();
        let h = header(&nwg).unwrap();
        assert_eq!(blocks(&back, &header(&back).unwrap()).unwrap(), blocks(&nwg, &h).unwrap(), "back and forth: the same decoded data");
        // A long path: everything after it moves on; the replay still reads whole.
        let long = format!("Maps/{}.w3x", "x".repeat(1000));
        let r = parse(&set_map_path(&nwg, &long).unwrap()).unwrap();
        assert_eq!((r.map_path.as_str(), r.orders.len(), r.coverage.unparsed_bytes), (long.as_str(), 2, 0));
        // Refused: empty, a zero byte, too long; the input isn't a replay.
        for p in ["", "a\0b", &"y".repeat(MAX_MAP_PATH + 1)] {
            assert!(matches!(set_map_path(&nwg, p), Err(ReplayError::Format(_))), "{p:?}");
        }
        assert!(set_map_path(b"nope", "maps\\x.w3x").is_err());
    }

    #[test]
    fn a_file_converts_once_and_the_input_is_never_written() {
        let dir = std::env::temp_dir().join(format!("w3proj-replay-convert-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let map = b"a made-up map file";
        let (input, output) = (dir.join("in.nwg"), dir.join("out.w3g"));
        let nwg = nwg_style(map);
        std::fs::write(&input, &nwg).unwrap();
        let h = MapHashes { md5: crate::digest::hex(&crate::digest::md5(map)), sha1: crate::digest::hex(&crate::digest::sha1(map)) };
        let r = parse(&nwg).unwrap();
        assert_eq!(hash_match(&r, &h), Some("md5"));
        assert_eq!(hash_match(&Replay { map_path: MAP.into(), ..r.clone() }, &h), Some("sha1"));
        assert_eq!(hash_match(&Replay { map_path: MAP.into(), map_sha1: None, ..r.clone() }, &h), None);
        let c = convert_file(&input, &output, "maps\\Made.w3x", false).unwrap();
        assert_eq!((c.from_path.as_str(), c.map_path.as_str()), (r.map_path.as_str(), "maps\\Made.w3x"));
        assert_eq!(parse(&std::fs::read(&output).unwrap()).unwrap().map_path, "maps\\Made.w3x");
        // There already: refused without force, replaced with it.
        let e = convert_file(&input, &output, "maps\\Other.w3x", false).unwrap_err();
        assert!(e.contains("there already"), "{e}");
        assert_eq!(parse(&std::fs::read(&output).unwrap()).unwrap().map_path, "maps\\Made.w3x", "left as it was");
        convert_file(&input, &output, "maps\\Other.w3x", true).unwrap();
        assert_eq!(parse(&std::fs::read(&output).unwrap()).unwrap().map_path, "maps\\Other.w3x");
        // The input as the output: refused even with force, the input unchanged.
        for force in [false, true] {
            let e = convert_file(&input, &input, "maps\\x.w3x", force).unwrap_err();
            assert!(e.contains("never overwritten"), "{e}");
        }
        assert_eq!(std::fs::read(&input).unwrap(), nwg);
        // Not a replay: nothing written.
        std::fs::write(dir.join("junk.w3g"), b"junk").unwrap();
        assert!(convert_file(&dir.join("junk.w3g"), &dir.join("j.w3g"), "maps\\x.w3x", false).is_err());
        assert!(!dir.join("j.w3g").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_map_files_hashes_and_a_missing_or_unreadable_one() {
        let dir = std::env::temp_dir().join(format!("w3proj-replay-hashes-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("folder.w3x")).unwrap();
        std::fs::write(dir.join("m.w3x"), b"abc").unwrap();
        let h = file_hashes(&dir.join("m.w3x")).unwrap().unwrap();
        assert_eq!((h.md5.as_str(), h.sha1.as_str()), ("900150983cd24fb0d6963f7d28e17f72", "a9993e364706816aba3e25717850c26c9cd0d89d"));
        assert_eq!(file_hashes(&dir.join("gone.w3x")), Ok(None), "missing: nothing to compare");
        assert!(file_hashes(&dir.join("folder.w3x")).is_err(), "there but not a file: said");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_folder_lists_its_replays_and_reads_each_or_says_why_not() {
        let dir = std::env::temp_dir().join(format!("w3proj-replay-folder-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("sub.w3g")).unwrap();
        std::fs::write(dir.join("b.W3G"), sample(MAP)).unwrap();
        std::fs::write(dir.join("a.w3g"), b"not a replay").unwrap();
        let mut old = sample(MAP);
        old[0x34..0x38].copy_from_slice(&10036u32.to_le_bytes());
        std::fs::write(dir.join("c.w3g"), old).unwrap();
        std::fs::write(dir.join("notes.txt"), "x").unwrap();
        std::fs::write(dir.join("d.nwg"), nwg_style(b"m")).unwrap();
        std::fs::write(dir.join("e.NWG"), b"x").unwrap();
        std::fs::write(dir.join("nwg"), b"x").unwrap();
        assert_eq!(folder_list(&dir).unwrap(), vec!["a.w3g", "b.W3G", "c.w3g", "d.nwg", "e.NWG"], "files only, the .w3g and .nwg ones, by name");
        assert!(folder_read(&dir.join("d.nwg"))["replay"]["mapPath"].as_str().unwrap().starts_with("Maps/dz/rpg/"));
        assert!(folder_list(&dir.join("missing")).is_err());
        assert_eq!(folder_read(&dir.join("b.W3G"))["replay"]["mapPath"], MAP);
        let a = folder_read(&dir.join("a.w3g"));
        assert_eq!(a["skipped"]["kind"], "unreadable");
        assert!(a["skipped"]["message"].as_str().unwrap().contains("not a Warcraft III replay"));
        let c = folder_read(&dir.join("c.w3g"));
        assert_eq!(c["skipped"]["kind"], "older");
        assert!(c["skipped"]["message"].as_str().unwrap().contains("10036"), "{c}");
        assert_eq!(folder_read(&dir.join("gone.w3g"))["skipped"]["kind"], "unreadable");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
