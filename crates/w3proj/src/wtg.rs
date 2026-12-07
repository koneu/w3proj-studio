//! `war3map.wtg` (GUI triggers, variables, categories), in the shape the app's trigger editor uses
//! (`app/src/lib/triggers/wtg.ts`, `TriggerFile`). A project keeps it as the folders of
//! `map/triggers/` (`crate::trigger_layout`).
//!
//! Reading needs the game's TriggerData.txt: parameters are stored without a count. Writing
//! doesn't, so a project packs without the game. Layouts:
//! Reforged: "WTG!", marker, version, 8 × (count, deleted ids), unknown, variables (with id and
//! parent), items (categories, triggers, script items, variables' folder entries).
//! Classic (v4/v7): "WTG!", version, categories, unknown, variables, triggers; categories are
//! turned into items (type 4) as the app does, and back.

use serde::{Deserialize, Serialize};

use crate::triggerdata::TriggerData;
use crate::{Error, Result};

const MARKER: u32 = 0x8000_0004;

#[derive(Serialize, Deserialize, PartialEq, Debug, Clone)]
pub struct TriggerFile {
    pub reforged: bool,
    pub version: u32,
    pub counts: Vec<Count>,
    pub unknown: u32,
    pub variables: Vec<Variable>,
    pub items: Vec<Item>,
}

#[derive(Serialize, Deserialize, PartialEq, Debug, Clone)]
pub struct Count {
    pub count: u32,
    pub deleted: Vec<u32>,
}

#[derive(Serialize, Deserialize, PartialEq, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Variable {
    pub name: String,
    #[serde(rename = "type")]
    pub ty: String,
    pub unknown: u32,
    pub is_array: bool,
    pub array_size: u32,
    pub initialized: bool,
    pub initial_value: String,
    pub id: u32,
    pub parent: i32,
}

#[derive(Serialize, Deserialize, PartialEq, Debug, Clone)]
#[serde(untagged)]
pub enum Item {
    Trigger(Trigger),
    Category(Category),
    Element(Element),
}

/// Types 1 (map), 2 (library), 4 (category).
#[derive(Serialize, Deserialize, PartialEq, Debug, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Category {
    #[serde(rename = "type")]
    pub ty: u32,
    pub id: u32,
    pub name: String,
    pub is_comment: u32,
    pub expanded: u32,
    pub parent: i32,
}

/// Types 8 (trigger), 16 (comment), 32 (script).
#[derive(Serialize, Deserialize, PartialEq, Debug, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Trigger {
    #[serde(rename = "type")]
    pub ty: u32,
    pub name: String,
    pub description: String,
    pub is_comment: u32,
    pub id: u32,
    pub enabled: bool,
    pub is_custom: bool,
    pub initially_off: bool,
    pub run_on_init: bool,
    pub parent: i32,
    pub ecas: Vec<Eca>,
}

/// Type 64 (a variable in the tree).
#[derive(Serialize, Deserialize, PartialEq, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Element {
    #[serde(rename = "type")]
    pub ty: u32,
    pub id: u32,
    pub name: String,
    pub parent: i32,
}

#[derive(Serialize, Deserialize, PartialEq, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Eca {
    pub kind: u32,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub group: Option<u32>,
    pub name: String,
    pub enabled: bool,
    pub params: Vec<Param>,
    pub children: Vec<Eca>,
}

#[derive(Serialize, Deserialize, PartialEq, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Param {
    #[serde(rename = "type")]
    pub ty: i32,
    pub value: String,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub call: Option<Box<Call>>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub index: Option<Box<Param>>,
}

#[derive(Serialize, Deserialize, PartialEq, Debug, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Call {
    pub kind: u32,
    pub name: String,
    pub has_params: bool,
    pub params: Vec<Param>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub trailer: Option<u32>,
}

fn err(m: impl Into<String>) -> Error {
    Error::Format(format!("war3map.wtg: {}", m.into()))
}

/// How deep actions and parameters may nest. Parsing recurses, and a stack overflow can't be
/// caught, so a crafted file has to be stopped. Anything deeper would not survive the JSON project
/// file either (serde_json stops at 128 levels), and real maps stay far below this.
const MAX_DEPTH: usize = 128;

struct Reader<'a> {
    b: &'a [u8],
    o: usize,
    depth: usize,
}

impl Reader<'_> {
    fn enter(&mut self) -> Result<()> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return Err(err(format!("nested more than {MAX_DEPTH} levels deep")));
        }
        Ok(())
    }
    fn u32(&mut self) -> Result<u32> {
        let s = self.b.get(self.o..self.o + 4).ok_or_else(|| err("truncated"))?;
        self.o += 4;
        Ok(u32::from_le_bytes(s.try_into().unwrap()))
    }
    fn i32(&mut self) -> Result<i32> {
        Ok(self.u32()? as i32)
    }
    fn flag(&mut self) -> Result<bool> {
        match self.u32()? {
            0 => Ok(false),
            1 => Ok(true),
            v => Err(err(format!("flag {v} at {}", self.o - 4))),
        }
    }
    fn str(&mut self) -> Result<String> {
        let rest = &self.b[self.o.min(self.b.len())..];
        let n = rest.iter().position(|&c| c == 0).ok_or_else(|| err("unterminated string"))?;
        self.o += n + 1;
        Ok(crate::lossless::decode(&rest[..n]))
    }
    fn list<T>(&mut self, mut f: impl FnMut(&mut Self) -> Result<T>) -> Result<Vec<T>> {
        let n = self.u32()? as usize;
        if n > self.b.len() {
            return Err(err("count larger than the file"));
        }
        // Nothing is reserved for the count: an item is many times the bytes it takes, and actions nest, so even a
        // capped reservation would add up over the levels. The list grows as items really read.
        let mut items = Vec::new();
        for _ in 0..n {
            items.push(f(self)?);
        }
        Ok(items)
    }
}

struct Ctx<'a> {
    data: &'a TriggerData,
    v7: bool,
}

impl Ctx<'_> {
    fn args(&self, kind: u32, name: &str) -> Result<usize> {
        self.data
            .arg_count(kind, name)
            .ok_or_else(|| err(format!("unknown trigger function \"{name}\" (not in TriggerData.txt)")))
    }
    fn param(&self, r: &mut Reader) -> Result<Param> {
        r.enter()?;
        let ty = r.i32()?;
        let value = r.str()?;
        let call = if r.flag()? {
            let kind = r.u32()?;
            let name = r.str()?;
            let has_params = r.flag()?;
            let n = if has_params { self.args(kind, &name)? } else { 0 };
            let params = (0..n).map(|_| self.param(r)).collect::<Result<_>>()?;
            let trailer = if self.v7 { Some(r.u32()?) } else { None };
            Some(Box::new(Call { kind, name, has_params, params, trailer }))
        } else {
            None
        };
        let index = if r.flag()? { Some(Box::new(self.param(r)?)) } else { None };
        r.depth -= 1;
        Ok(Param { ty, value, call, index })
    }
    fn eca(&self, r: &mut Reader, child: bool) -> Result<Eca> {
        r.enter()?;
        let kind = r.u32()?;
        let group = if child { Some(r.u32()?) } else { None };
        let name = r.str()?;
        let enabled = r.flag()?;
        let params = (0..self.args(kind, &name)?).map(|_| self.param(r)).collect::<Result<_>>()?;
        let children = if self.v7 { r.list(|r| self.eca(r, true))? } else { Vec::new() };
        r.depth -= 1;
        Ok(Eca { kind, group, name, enabled, params, children })
    }
    fn trigger(&self, r: &mut Reader, ty: u32, id: Option<u32>) -> Result<Trigger> {
        let name = r.str()?;
        let description = r.str()?;
        let is_comment = if self.v7 { r.u32()? } else { 0 };
        let id = match id {
            Some(i) => i,
            None => r.u32()?,
        };
        Ok(Trigger {
            ty,
            name,
            description,
            is_comment,
            id,
            enabled: r.flag()?,
            is_custom: r.flag()?,
            initially_off: r.flag()?,
            run_on_init: r.flag()?,
            parent: r.i32()?,
            ecas: r.list(|r| self.eca(r, false))?,
        })
    }
}

pub fn parse(b: &[u8], data: &TriggerData) -> Result<TriggerFile> {
    if b.get(..4) != Some(b"WTG!") {
        return Err(err("missing WTG! header"));
    }
    let mut r = Reader { b, o: 4, depth: 0 };
    let first = r.u32()?;
    let f = if first == MARKER {
        let version = r.u32()?;
        let ctx = Ctx { data, v7: true };
        let counts = (0..8)
            .map(|_| Ok(Count { count: r.u32()?, deleted: r.list(|r| r.u32())? }))
            .collect::<Result<_>>()?;
        let unknown = r.u32()?;
        let variables = r.list(|r| {
            Ok(Variable {
                name: r.str()?,
                ty: r.str()?,
                unknown: r.u32()?,
                is_array: r.flag()?,
                array_size: r.u32()?,
                initialized: r.flag()?,
                initial_value: r.str()?,
                id: r.u32()?,
                parent: r.i32()?,
            })
        })?;
        let items = r.list(|r| {
            let ty = r.u32()?;
            Ok(match ty {
                1 | 2 | 4 => Item::Category(Category {
                    ty,
                    id: r.u32()?,
                    name: r.str()?,
                    is_comment: r.u32()?,
                    expanded: r.u32()?,
                    parent: r.i32()?,
                }),
                8 | 16 | 32 => Item::Trigger(ctx.trigger(r, ty, None)?),
                64 => Item::Element(Element { ty, id: r.u32()?, name: r.str()?, parent: r.i32()? }),
                t => return Err(err(format!("unknown item type {t}"))),
            })
        })?;
        TriggerFile { reforged: true, version, counts, unknown, variables, items }
    } else {
        let version = first;
        if version != 4 && version != 7 {
            return Err(err(format!("unsupported version {version}")));
        }
        let ctx = Ctx { data, v7: version == 7 };
        let mut items = r.list(|r| {
            let id = r.u32()?;
            let name = r.str()?;
            let is_comment = if ctx.v7 { r.u32()? } else { 0 };
            Ok(Item::Category(Category { ty: 4, id, name, is_comment, expanded: 1, parent: -1 }))
        })?;
        let unknown = r.u32()?;
        let mut i = 0;
        let variables = r.list(|r| {
            let v = Variable {
                name: r.str()?,
                ty: r.str()?,
                unknown: r.u32()?,
                is_array: r.flag()?,
                array_size: if ctx.v7 { r.u32()? } else { 1 },
                initialized: r.flag()?,
                initial_value: r.str()?,
                id: i,
                parent: -1,
            };
            i += 1;
            Ok(v)
        })?;
        let mut i = 0;
        let triggers = r.list(|r| {
            let t = ctx.trigger(r, 8, Some(i))?;
            i += 1;
            Ok(Item::Trigger(t))
        })?;
        items.extend(triggers);
        TriggerFile { reforged: false, version, counts: Vec::new(), unknown, variables, items }
    };
    if r.o != b.len() {
        return Err(err(format!("{} bytes after the trigger data", b.len().saturating_sub(r.o))));
    }
    Ok(f)
}

struct Writer {
    out: Vec<u8>,
    v7: bool,
}

impl Writer {
    fn u32(&mut self, v: u32) {
        self.out.extend_from_slice(&v.to_le_bytes());
    }
    fn i32(&mut self, v: i32) {
        self.u32(v as u32);
    }
    fn str(&mut self, s: &str) {
        self.out.extend_from_slice(&crate::lossless::encode(s));
        self.out.push(0);
    }
    fn param(&mut self, p: &Param) {
        self.i32(p.ty);
        self.str(&p.value);
        self.u32(p.call.is_some() as u32);
        if let Some(c) = &p.call {
            self.u32(c.kind);
            self.str(&c.name);
            self.u32(c.has_params as u32);
            if c.has_params {
                for q in &c.params {
                    self.param(q);
                }
            }
            if self.v7 {
                self.u32(c.trailer.unwrap_or(0));
            }
        }
        self.u32(p.index.is_some() as u32);
        if let Some(i) = &p.index {
            self.param(i);
        }
    }
    fn eca(&mut self, e: &Eca, child: bool) {
        self.u32(e.kind);
        if child {
            self.u32(e.group.unwrap_or(0));
        }
        self.str(&e.name);
        self.u32(e.enabled as u32);
        for p in &e.params {
            self.param(p);
        }
        if self.v7 {
            self.u32(e.children.len() as u32);
            for c in &e.children {
                self.eca(c, true);
            }
        }
    }
    fn flags(&mut self, t: &Trigger) {
        for f in [t.enabled, t.is_custom, t.initially_off, t.run_on_init] {
            self.u32(f as u32);
        }
        self.i32(t.parent);
        self.u32(t.ecas.len() as u32);
        for e in &t.ecas {
            self.eca(e, false);
        }
    }
}

pub fn write(f: &TriggerFile) -> Vec<u8> {
    let mut w = Writer { out: b"WTG!".to_vec(), v7: f.reforged || f.version == 7 };
    if f.reforged {
        w.u32(MARKER);
        w.u32(f.version);
        for c in &f.counts {
            w.u32(c.count);
            w.u32(c.deleted.len() as u32);
            for d in &c.deleted {
                w.u32(*d);
            }
        }
        w.u32(f.unknown);
        w.u32(f.variables.len() as u32);
        for v in &f.variables {
            w.str(&v.name);
            w.str(&v.ty);
            w.u32(v.unknown);
            w.u32(v.is_array as u32);
            w.u32(v.array_size);
            w.u32(v.initialized as u32);
            w.str(&v.initial_value);
            w.u32(v.id);
            w.i32(v.parent);
        }
        w.u32(f.items.len() as u32);
        for it in &f.items {
            match it {
                Item::Element(e) => {
                    w.u32(e.ty);
                    w.u32(e.id);
                    w.str(&e.name);
                    w.i32(e.parent);
                }
                Item::Category(c) => {
                    w.u32(c.ty);
                    w.u32(c.id);
                    w.str(&c.name);
                    w.u32(c.is_comment);
                    w.u32(c.expanded);
                    w.i32(c.parent);
                }
                Item::Trigger(t) => {
                    w.u32(t.ty);
                    w.str(&t.name);
                    w.str(&t.description);
                    w.u32(t.is_comment);
                    w.u32(t.id);
                    w.flags(t);
                }
            }
        }
        return w.out;
    }
    let v7 = w.v7;
    let categories: Vec<&Category> = f.items.iter().filter_map(|i| if let Item::Category(c) = i { Some(c) } else { None }).collect();
    w.u32(f.version);
    w.u32(categories.len() as u32);
    for c in categories {
        w.u32(c.id);
        w.str(&c.name);
        if v7 {
            w.u32(c.is_comment);
        }
    }
    w.u32(f.unknown);
    w.u32(f.variables.len() as u32);
    for v in &f.variables {
        w.str(&v.name);
        w.str(&v.ty);
        w.u32(v.unknown);
        w.u32(v.is_array as u32);
        if v7 {
            w.u32(v.array_size);
        }
        w.u32(v.initialized as u32);
        w.str(&v.initial_value);
    }
    let triggers: Vec<&Trigger> = f.items.iter().filter_map(|i| if let Item::Trigger(t) = i { Some(t) } else { None }).collect();
    w.u32(triggers.len() as u32);
    for t in triggers {
        w.str(&t.name);
        w.str(&t.description);
        if v7 {
            w.u32(t.is_comment);
        }
        w.flags(t);
    }
    w.out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn data() -> TriggerData {
        TriggerData::parse("[TriggerActions]\nDoIt=0,string\n")
    }

    /// A classic file written by hand, byte by byte: one category, no variables, one trigger with one action.
    fn classic(version: u32) -> Vec<u8> {
        let v7 = version == 7;
        let mut b = b"WTG!".to_vec();
        let u = |b: &mut Vec<u8>, v: u32| b.extend_from_slice(&v.to_le_bytes());
        u(&mut b, version);
        u(&mut b, 1); // categories
        u(&mut b, 5);
        b.extend_from_slice(b"Cat\0");
        if v7 {
            u(&mut b, 0);
        }
        u(&mut b, 0); // unknown
        u(&mut b, 0); // variables
        u(&mut b, 1); // triggers
        b.extend_from_slice(b"T\0\0"); // name, description
        if v7 {
            u(&mut b, 0); // is comment
        }
        for v in [1, 0, 0, 0] {
            u(&mut b, v); // enabled, custom, initially off, run on init
        }
        u(&mut b, 5); // parent category
        u(&mut b, 1); // actions
        u(&mut b, 2); // kind: action
        b.extend_from_slice(b"DoIt\0");
        u(&mut b, 1); // enabled
        u(&mut b, 3); // parameter: string
        b.extend_from_slice(b"\"x\"\0");
        u(&mut b, 0); // no call
        u(&mut b, 0); // no index
        if v7 {
            u(&mut b, 0); // no children
        }
        b
    }

    #[test]
    fn classic_v4_and_v7_read_and_write_the_same_bytes() {
        for version in [4, 7] {
            let bytes = classic(version);
            let f = parse(&bytes, &data()).unwrap();
            assert!(!f.reforged);
            assert_eq!(f.version, version);
            assert_eq!(f.items.len(), 2, "a category and a trigger");
            let Item::Trigger(t) = &f.items[1] else { panic!("no trigger") };
            assert_eq!((t.parent, t.ecas.len(), t.ecas[0].params[0].value.as_str()), (5, 1, "\"x\""));
            assert_eq!(write(&f), bytes, "v{version} didn't survive a rewrite");
            // Control: a byte more is rejected, so the equality above isn't a vacuous one.
            let mut longer = bytes.clone();
            longer.push(0);
            assert!(parse(&longer, &data()).is_err());
        }
    }

    fn data_with_call() -> TriggerData {
        TriggerData::parse("[TriggerActions]\nDoIt=0,string\nWait=0,nothing\n[TriggerCalls]\nGetX=0,1,real,string\n")
    }

    /// A Reforged file written by hand: counts (one with deleted ids), an array variable, a map
    /// category, a folder, a trigger whose action has a child and a parameter with a call (taking a
    /// parameter) and an array index, a variable's folder entry and a script item.
    fn reforged() -> Vec<u8> {
        let mut b = b"WTG!".to_vec();
        let u = |b: &mut Vec<u8>, v: u32| b.extend_from_slice(&v.to_le_bytes());
        let s = |b: &mut Vec<u8>, t: &[u8]| {
            b.extend_from_slice(t);
            b.push(0);
        };
        u(&mut b, MARKER);
        u(&mut b, 7); // version
        for k in 0..8 {
            u(&mut b, 10 + k); // count
            if k == 2 {
                u(&mut b, 2);
                u(&mut b, 0x0600_0001);
                u(&mut b, 0x0600_0003);
            } else {
                u(&mut b, 0);
            }
        }
        u(&mut b, 2); // unknown
        u(&mut b, 1); // variables
        s(&mut b, b"Heroes");
        s(&mut b, b"unit");
        u(&mut b, 1); // unknown
        u(&mut b, 1); // array
        u(&mut b, 12); // size
        u(&mut b, 0); // not initialized
        s(&mut b, b"");
        u(&mut b, 0x0600_0002); // id
        u(&mut b, 0x0200_0001u32); // parent
        u(&mut b, 5); // items
        // A map category, then a folder in it.
        u(&mut b, 1);
        u(&mut b, 0x0200_0000);
        s(&mut b, b"map.w3x");
        u(&mut b, 0);
        u(&mut b, 1);
        u(&mut b, u32::MAX);
        u(&mut b, 4);
        u(&mut b, 0x0200_0001);
        s(&mut b, b"Folder");
        u(&mut b, 0);
        u(&mut b, 0);
        u(&mut b, 0x0200_0000);
        // A trigger.
        u(&mut b, 8);
        s(&mut b, b"Spawn");
        s(&mut b, b"desc");
        u(&mut b, 0); // is comment
        u(&mut b, 0x0300_0001); // id
        for v in [1, 0, 1, 0] {
            u(&mut b, v); // enabled, custom, initially off, run on init
        }
        u(&mut b, 0x0200_0001); // parent
        u(&mut b, 1); // one action
        u(&mut b, 2); // kind
        s(&mut b, b"DoIt");
        u(&mut b, 1); // enabled
        u(&mut b, 2); // parameter type: function
        s(&mut b, b"GetX");
        u(&mut b, 1); // a call
        u(&mut b, 3); // kind: call
        s(&mut b, b"GetX");
        u(&mut b, 1); // with parameters
        u(&mut b, 3); // its parameter: a string
        s(&mut b, b"\"a\"");
        u(&mut b, 0); // no call
        u(&mut b, 0); // no index
        u(&mut b, 9); // trailer
        u(&mut b, 1); // an index
        u(&mut b, 0); // the index: a preset
        s(&mut b, b"1");
        u(&mut b, 0);
        u(&mut b, 0);
        u(&mut b, 1); // one child
        u(&mut b, 2); // kind
        u(&mut b, 1); // group
        s(&mut b, b"Wait");
        u(&mut b, 0); // disabled
        u(&mut b, 0); // no children
        // The variable's entry in the tree, and a script item.
        u(&mut b, 64);
        u(&mut b, 0x0600_0002);
        s(&mut b, b"Heroes");
        u(&mut b, 0x0200_0001);
        u(&mut b, 32);
        s(&mut b, b"Lib");
        s(&mut b, b"");
        u(&mut b, 0);
        u(&mut b, 0x0300_0002);
        for v in [1, 1, 0, 0] {
            u(&mut b, v);
        }
        u(&mut b, 0x0200_0000);
        u(&mut b, 0); // no actions
        b
    }

    #[test]
    fn reforged_reads_every_kind_of_item_and_writes_the_same_bytes() {
        let bytes = reforged();
        let f = parse(&bytes, &data_with_call()).unwrap();
        assert!(f.reforged);
        assert_eq!((f.version, f.unknown, f.counts.len()), (7, 2, 8));
        assert_eq!(f.counts[2], Count { count: 12, deleted: vec![0x0600_0001, 0x0600_0003] });
        let v = &f.variables[0];
        assert_eq!((v.name.as_str(), v.ty.as_str(), v.is_array, v.array_size, v.id, v.parent), ("Heroes", "unit", true, 12, 0x0600_0002, 0x0200_0001));
        let kinds: Vec<u32> = f
            .items
            .iter()
            .map(|i| match i {
                Item::Category(c) => c.ty,
                Item::Trigger(t) => t.ty,
                Item::Element(e) => e.ty,
            })
            .collect();
        assert_eq!(kinds, [1, 4, 8, 64, 32]);
        let Item::Category(map) = &f.items[0] else { panic!() };
        assert_eq!((map.expanded, map.parent), (1, -1));
        let Item::Trigger(t) = &f.items[2] else { panic!() };
        assert_eq!((t.enabled, t.is_custom, t.initially_off, t.run_on_init), (true, false, true, false));
        let p = &t.ecas[0].params[0];
        let call = p.call.as_ref().unwrap();
        assert_eq!((call.name.as_str(), call.has_params, call.params.len(), call.trailer), ("GetX", true, 1, Some(9)));
        assert_eq!(call.params[0].value, "\"a\"");
        assert_eq!(p.index.as_ref().unwrap().value, "1");
        let child = &t.ecas[0].children[0];
        assert_eq!((child.group, child.name.as_str(), child.enabled), (Some(1), "Wait", false));
        assert_eq!(t.ecas[0].group, None, "a top-level action has no group");
        assert_eq!(write(&f), bytes);
        // Control: the same file with one item fewer in its count is not read as the same.
        let mut short = bytes.clone();
        let at = short.windows(8).position(|w| w == [5, 0, 0, 0, 1, 0, 0, 0]).unwrap();
        short[at] = 4;
        assert!(parse(&short, &data_with_call()).is_err(), "the left-over item is trailing data");
    }

    /// Maps come from strangers: a file cut off anywhere is an error, never a panic or a partial read.
    #[test]
    fn a_file_cut_off_anywhere_is_an_error() {
        for (bytes, data) in [(reforged(), data_with_call()), (classic(7), data()), (classic(4), data())] {
            for n in 0..bytes.len() {
                assert!(parse(&bytes[..n], &data).is_err(), "{n} of {} bytes read", bytes.len());
            }
        }
    }

    #[test]
    fn bad_values_are_turned_away_with_what_is_wrong() {
        let msg = |b: &[u8], d: &TriggerData| parse(b, d).unwrap_err().to_string();
        assert!(msg(b"WTG", &data()).contains("header"));
        assert!(msg(b"WTF!\x07\0\0\0", &data()).contains("header"));
        let mut v5 = classic(7);
        v5[4] = 5;
        assert!(msg(&v5, &data()).contains("unsupported version 5"));
        // A count larger than the file is refused before anything is allocated for it.
        let mut huge = classic(7);
        huge[8..12].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(msg(&huge, &data()).contains("count larger than the file"));
        // A flag must be 0 or 1 (the trigger's "enabled" here).
        let mut flag = classic(7);
        let at = flag.windows(3).position(|w| w == b"T\0\0").unwrap() + 3 + 4;
        flag[at] = 2;
        assert!(msg(&flag, &data()).contains("flag 2"));
        // A function TriggerData doesn't know: its parameter count is unknown, so reading stops.
        assert!(msg(&classic(7), &TriggerData::parse("[TriggerActions]\nOther=0\n")).contains("DoIt"));
        // An item type Reforged doesn't have.
        let mut item = reforged();
        let at = item.windows(4).position(|w| w == [64, 0, 0, 0]).unwrap();
        item[at] = 65;
        assert!(msg(&item, &data_with_call()).contains("unknown item type 65"));
    }

    /// A classic v7 trigger with `actions` actions of `DoIt("x")`, each nested `nest` deep in the one before.
    fn many(actions: usize, nest: usize) -> Vec<u8> {
        let mut f = parse(&classic(7), &data()).unwrap();
        let Item::Trigger(t) = &mut f.items[1] else { panic!() };
        let one = t.ecas[0].clone();
        let mut deep = one.clone();
        for _ in 1..nest {
            let mut outer = one.clone();
            let mut child = deep;
            child.group = Some(0);
            outer.children.push(child);
            deep = outer;
        }
        t.ecas = vec![deep; actions];
        write(&f)
    }

    /// The depth limit counts nesting, not how many things there are: siblings must not add up.
    #[test]
    fn many_actions_side_by_side_are_not_deep() {
        let f = parse(&many(500, 1), &data()).unwrap();
        let Item::Trigger(t) = &f.items[1] else { panic!() };
        assert_eq!(t.ecas.len(), 500);
        // 70 actions each holding one: well within the depth, but 140 levels if siblings counted.
        parse(&many(70, 2), &data()).unwrap();
    }

    /// Exactly MAX_DEPTH levels are read, one more is not (the innermost action's parameter is a level).
    #[test]
    fn the_depth_limit_is_exact() {
        let at = |levels: usize| {
            std::thread::Builder::new()
                .stack_size(64 << 20)
                .spawn(move || parse(&many(1, levels - 1), &data()).map(drop).map_err(|e| e.to_string()))
                .unwrap()
                .join()
                .unwrap()
        };
        at(MAX_DEPTH).unwrap();
        assert!(at(MAX_DEPTH + 1).unwrap_err().contains("nested"));
    }

    #[test]
    fn classic_triggers_are_numbered_in_order() {
        let mut f = parse(&classic(7), &data()).unwrap();
        let t = f.items[1].clone();
        f.items.extend([t.clone(), t]);
        let back = parse(&write(&f), &data()).unwrap();
        let ids: Vec<u32> = back.items.iter().filter_map(|i| if let Item::Trigger(t) = i { Some(t.id) } else { None }).collect();
        assert_eq!(ids, [0, 1, 2]);
    }

    /// A count as large as the file (not larger) gets as far as the data runs out.
    #[test]
    fn a_count_as_large_as_the_file_is_read_until_it_ends() {
        let mut b = classic(7);
        let len = b.len() as u32;
        b[8..12].copy_from_slice(&len.to_le_bytes());
        assert!(parse(&b, &data()).unwrap_err().to_string().contains("truncated"));
        b[8..12].copy_from_slice(&(len + 1).to_le_bytes());
        assert!(parse(&b, &data()).unwrap_err().to_string().contains("count larger than the file"));
    }

    /// Classic v4 has no array sizes, comments or per-variable ids: they come back as the app expects
    /// (size 1, ids in order, no parent), and writing v4 leaves them out again.
    #[test]
    fn classic_v4_fills_in_what_it_does_not_store() {
        let var = |name: &str, size: u32| Variable {
            name: name.into(),
            ty: "integer".into(),
            unknown: 1,
            is_array: false,
            array_size: size,
            initialized: true,
            initial_value: "3".into(),
            id: 0,
            parent: -1,
        };
        let mut f = parse(&classic(4), &data()).unwrap();
        f.variables = vec![var("a", 1), var("b", 1)];
        let back = parse(&write(&f), &data()).unwrap();
        assert_eq!(back.variables.iter().map(|v| (v.name.as_str(), v.id, v.parent)).collect::<Vec<_>>(), [("a", 0, -1), ("b", 1, -1)]);
        // A size that v4 can't hold isn't written: it reads back as 1.
        f.variables = vec![var("a", 8)];
        assert_eq!(parse(&write(&f), &data()).unwrap().variables[0].array_size, 1);
        // Control: v7 keeps it.
        let mut f7 = parse(&classic(7), &data()).unwrap();
        f7.variables = vec![var("a", 8)];
        assert_eq!(parse(&write(&f7), &data()).unwrap().variables[0].array_size, 8);
    }
}
