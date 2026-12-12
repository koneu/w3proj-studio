//! The three-way merge of JSON values by entry (`super`): a value both sides changed alike, or one side only, merges;
//! one both sides changed differently is a conflict, settled by the choice given for it (ours when there is none).
//! Lists of entries are merged by an identity the entries carry (a creation number, a name, a string's number), their
//! order by where each side put what it added.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use serde_json::{Map, Value};

use super::{Choice, Conflict};

/// What one merge collects: the conflicts met (each settled as `choices` says, ours without a choice).
pub(crate) struct Ctx<'a> {
    pub choices: &'a BTreeMap<String, Choice>,
    pub conflicts: Vec<Conflict>,
}

/// How long a side's text may be in a conflict's description.
const PREVIEW: usize = 240;

/// A value as a conflict shows it: compact JSON, cut short; "(absent)" for none.
pub(crate) fn preview(v: Option<&Value>) -> String {
    match v {
        None => "(absent)".into(),
        Some(Value::String(s)) => cut(s),
        Some(v) => cut(&v.to_string()),
    }
}

/// `s` on one line (a line break shown as ⏎), cut short.
pub(crate) fn cut(s: &str) -> String {
    let s = s.trim_end_matches(['\r', '\n']).replace("\r\n", "\n").replace('\n', " ⏎ ");
    if s.chars().count() <= PREVIEW {
        return s;
    }
    let mut out: String = s.chars().take(PREVIEW).collect();
    out.push('…');
    out
}

impl Ctx<'_> {
    /// Records a conflict on `id` and gives the side its choice takes.
    pub fn conflict<T: Clone>(&mut self, id: &str, label: &str, base: bool, ours: Option<&T>, theirs: Option<&T>, show: &dyn Fn(Option<&T>) -> String) -> Option<T> {
        // The top object's keys are built as "/key" and its labels as ": key": without the lead they read better.
        let (id, label) = (id.trim_start_matches('/'), label.trim_start_matches(": "));
        let reason = match (base, ours.is_some(), theirs.is_some()) {
            (false, _, _) => "both sides added it, differently",
            (true, true, true) => "both sides changed it, differently",
            (true, false, _) => "this side deleted it, the merged branch changed it",
            (true, _, false) => "this side changed it, the merged branch deleted it",
        };
        self.conflicts.push(Conflict { id: id.to_string(), label: label.to_string(), reason: reason.to_string(), ours: show(ours), theirs: show(theirs) });
        match self.choices.get(id) {
            Some(Choice::Theirs) => theirs.cloned(),
            _ => ours.cloned(),
        }
    }
}

/// One value merged as a whole.
pub(crate) fn value3(ctx: &mut Ctx, id: &str, label: &str, base: Option<&Value>, ours: Option<&Value>, theirs: Option<&Value>) -> Option<Value> {
    if ours == theirs || base == theirs {
        return ours.cloned();
    }
    if base == ours {
        return theirs.cloned();
    }
    ctx.conflict(id, label, base.is_some(), ours, theirs, &preview)
}

/// How a field of an object is merged.
#[derive(Clone, Copy)]
pub(crate) enum Field {
    /// As a whole.
    Whole,
    /// Field by field, where both sides have it as an object (with the rule for its fields).
    Fields(fn(&str) -> Field),
    /// A list of entries by identity (`List`).
    List(&'static List),
    /// A GUI trigger's ECAs (`super::ecas`).
    Ecas,
}

/// A list of entries merged by identity.
pub(crate) struct List {
    /// An entry's identity; None: it has none (merged with the other entries without one, as a group).
    pub key: fn(&Value) -> Option<String>,
    /// What a conflict on an entry calls it ("unit hfoo 10003").
    pub label: fn(&Value) -> String,
    /// How an entry both sides have is merged.
    pub entry: Field,
    /// Whether the order is the list's own (a conflict when both sides changed it differently); otherwise the caller
    /// sorts the list itself.
    pub ordered: bool,
}

/// Merges a field (`id`, `label`: its conflict's) by its rule.
#[allow(clippy::too_many_arguments)]
pub(crate) fn field3(ctx: &mut Ctx, rule: Field, id: &str, label: &str, base: Option<&Value>, ours: Option<&Value>, theirs: Option<&Value>, renumber: &mut dyn Renumber) -> Option<Value> {
    if ours == theirs || base == theirs {
        return ours.cloned();
    }
    if base == ours {
        return theirs.cloned();
    }
    match (rule, base, ours, theirs) {
        (Field::Fields(f), b, Some(Value::Object(o)), Some(Value::Object(t))) if b.is_none_or(Value::is_object) => {
            Some(Value::Object(object3(ctx, id, label, b.and_then(Value::as_object), o, t, f, renumber)))
        }
        (Field::List(list), b, Some(Value::Array(o)), Some(Value::Array(t))) if b.is_none_or(Value::is_array) => {
            let empty = Vec::new();
            // A list's entries are named by their own label; one inside an entry ("data: mods") says where too.
            let label = label.trim_start_matches(": ");
            let within = if label.contains(": ") { label } else { "" };
            Some(Value::Array(list3(ctx, id, within, list, b.and_then(Value::as_array).unwrap_or(&empty), o, t, renumber)))
        }
        (Field::Ecas, b, Some(Value::Array(o)), Some(Value::Array(t))) if b.is_none_or(Value::is_array) => {
            let empty = Vec::new();
            match super::ecas::ecas3(ctx, id, label, b.and_then(Value::as_array).unwrap_or(&empty), o, t) {
                Some(merged) => Some(Value::Array(merged)),
                None => ctx.conflict(id, label, base.is_some(), ours, theirs, &preview),
            }
        }
        _ => ctx.conflict(id, label, base.is_some(), ours, theirs, &preview),
    }
}

/// Two objects both sides have (and the base's, when it has one) merged key by key; the keys in ours' order, those only
/// theirs added after the key they follow there.
#[allow(clippy::too_many_arguments)]
pub(crate) fn object3(ctx: &mut Ctx, id: &str, label: &str, base: Option<&Map<String, Value>>, ours: &Map<String, Value>, theirs: &Map<String, Value>, rule: fn(&str) -> Field, renumber: &mut dyn Renumber) -> Map<String, Value> {
    let keys = |m: Option<&Map<String, Value>>| m.map(|m| m.keys().cloned().collect::<Vec<_>>()).unwrap_or_default();
    let (order, _) = order3(&keys(base), &keys(Some(ours)), &keys(Some(theirs)), false);
    let mut out = Map::new();
    for k in order {
        let v = field3(ctx, rule(&k), &format!("{id}/{k}"), &format!("{label}: {k}"), base.and_then(|b| b.get(&k)), ours.get(&k), theirs.get(&k), renumber);
        if let Some(v) = v {
            out.insert(k, v);
        }
    }
    out
}

/// What gives an entry both sides added under one identity, with different contents, a new identity: Some(theirs
/// renumbered) when it can, None when it is a conflict. `taken`: the identities the merged list holds so far.
pub(crate) trait Renumber {
    fn renumber(&mut self, list_id: &str, key: &str, theirs: &Value, taken: &BTreeSet<String>) -> Option<Value>;
}

/// No renumbering: every such entry is a conflict.
pub(crate) struct NoRenumber;

impl Renumber for NoRenumber {
    fn renumber(&mut self, _: &str, _: &str, _: &Value, _: &BTreeSet<String>) -> Option<Value> {
        None
    }
}

/// Two lists of entries merged by identity (`list.key`). Entries without one, and identities a list holds twice, are
/// merged as one group: what one side changed of the group is taken, both sides' changes when they touch different
/// entries, and a conflict on the group when both changed one entry.
#[allow(clippy::too_many_arguments)]
pub(crate) fn list3(ctx: &mut Ctx, id: &str, within: &str, list: &List, base: &[Value], ours: &[Value], theirs: &[Value], renumber: &mut dyn Renumber) -> Vec<Value> {
    let keyed = |l: &[Value]| l.iter().map(|v| (list.key)(v)).collect::<Vec<_>>();
    let (kb, ko, kt) = (keyed(base), keyed(ours), keyed(theirs));
    // An identity a list holds twice isn't one.
    let mut twice: HashSet<String> = HashSet::new();
    for keys in [&kb, &ko, &kt] {
        let mut seen = HashSet::new();
        for k in keys.iter().flatten() {
            if !seen.insert(k) {
                twice.insert(k.clone());
            }
        }
    }
    let split = |l: &[Value], keys: &[Option<String>]| {
        let mut map: HashMap<String, Value> = HashMap::new();
        let mut order = Vec::new();
        let mut loose = Vec::new();
        for (v, k) in l.iter().zip(keys) {
            match k {
                Some(k) if !twice.contains(k) => {
                    order.push(k.clone());
                    map.insert(k.clone(), v.clone());
                }
                _ => loose.push(v.clone()),
            }
        }
        (map, order, loose)
    };
    let (mb, ob, lb) = split(base, &kb);
    let (mo, oo, lo) = split(ours, &ko);
    let (mt, ot, lt) = split(theirs, &kt);
    let ordered = order3(&ob, &oo, &ot, list.ordered);
    let order = match ordered {
        (order, None) => order,
        (order, Some(theirs_order)) => {
            let shown = |o: Option<&Vec<String>>| cut(&o.map(|o| o.join(", ")).unwrap_or_default());
            match ctx.conflict(&format!("{id}/order"), &format!("{id}: the order"), true, Some(&order), Some(&theirs_order), &shown) {
                Some(o) => o,
                None => order,
            }
        }
    };
    let mut out = Vec::new();
    let mut taken: BTreeSet<String> = order.iter().filter(|k| mo.contains_key(*k) || mt.contains_key(*k)).cloned().collect();
    for k in &order {
        let (b, o, t) = (mb.get(k), mo.get(k), mt.get(k));
        let eid = format!("{id}/{k}");
        let own = (list.label)(o.or(t).or(b).expect("a key of one of the lists"));
        let label = if within.is_empty() { own } else { format!("{within}: {own}") };
        match (b, o, t) {
            (None, Some(o), Some(t)) if o != t => {
                out.push(o.clone());
                if let Some(t2) = renumber.renumber(id, k, t, &taken) {
                    if let Some(k2) = (list.key)(&t2) {
                        taken.insert(k2);
                    }
                    out.push(t2);
                } else if let Some(v) = ctx.conflict(&eid, &label, false, Some(o), Some(t), &preview) {
                    *out.last_mut().expect("just pushed") = v;
                }
            }
            (b, Some(_), Some(_)) => {
                if let Some(v) = field3(ctx, list.entry, &eid, &label, b, o, t, renumber) {
                    out.push(v);
                }
            }
            _ => {
                if let Some(v) = value3(ctx, &eid, &label, b, o, t) {
                    out.push(v);
                }
            }
        }
    }
    out.extend(loose3(ctx, id, &lb, &lo, &lt));
    out
}

/// The entries without an identity, as a group (`list3`).
fn loose3(ctx: &mut Ctx, id: &str, base: &[Value], ours: &[Value], theirs: &[Value]) -> Vec<Value> {
    let counts = |l: &[Value]| {
        let mut m: BTreeMap<String, usize> = BTreeMap::new();
        for v in l {
            *m.entry(v.to_string()).or_default() += 1;
        }
        m
    };
    let (cb, co, ct) = (counts(base), counts(ours), counts(theirs));
    if co == ct || cb == ct {
        return ours.to_vec();
    }
    if cb == co {
        return theirs.to_vec();
    }
    // What each side took away from the base and added to it.
    let diff = |a: &BTreeMap<String, usize>, b: &BTreeMap<String, usize>| -> BTreeMap<String, usize> {
        a.iter().filter_map(|(k, n)| n.checked_sub(b.get(k).copied().unwrap_or(0)).filter(|d| *d > 0).map(|d| (k.clone(), d))).collect()
    };
    let (gone_o, gone_t) = (diff(&cb, &co), diff(&cb, &ct));
    let (new_o, new_t) = (diff(&co, &cb), diff(&ct, &cb));
    let both_gone = gone_o.keys().any(|k| gone_t.contains_key(k));
    if both_gone && new_o != new_t {
        // Both changed one entry (taken away and added again): which of the two is meant isn't known.
        let label = format!("{id}: the entries without a number of their own");
        let shown = |l: Option<&Vec<Value>>| cut(&format!("{} entries", l.map_or(0, Vec::len)));
        return ctx.conflict(&format!("{id}/unnumbered"), &label, true, Some(&ours.to_vec()), Some(&theirs.to_vec()), &shown).unwrap_or_default();
    }
    // Ours, less what theirs took away (and ours didn't), with what theirs added (and ours didn't).
    let mut drop: BTreeMap<String, usize> = diff(&gone_t, &gone_o);
    let mut out = Vec::new();
    for v in ours {
        let s = v.to_string();
        if let Some(n) = drop.get_mut(&s).filter(|n| **n > 0) {
            *n -= 1;
            continue;
        }
        out.push(v.clone());
    }
    let mut add: BTreeMap<String, usize> = diff(&new_t, &new_o);
    for v in theirs {
        let s = v.to_string();
        if let Some(n) = add.get_mut(&s).filter(|n| **n > 0) {
            *n -= 1;
            out.push(v.clone());
        }
    }
    out
}

/// The order of three lists of identities, each once in its list: the order of the side that kept the order of the
/// entries all three hold (ours when both did, or both changed it alike), with what the other side added put after
/// the entry it follows there (after what the first side added at that place). The list holds every identity of
/// ours and theirs; what merges away is the caller's to leave out. With `report`, both sides changing the order
/// differently gives theirs' order too (Some): the caller's conflict; ours' order is the first.
pub(crate) fn order3(base: &[String], ours: &[String], theirs: &[String], report: bool) -> (Vec<String>, Option<Vec<String>>) {
    let in_all: HashSet<&String> = {
        let o: HashSet<&String> = ours.iter().collect();
        let t: HashSet<&String> = theirs.iter().collect();
        base.iter().filter(|k| o.contains(k) && t.contains(k)).collect()
    };
    let common = |l: &[String]| l.iter().filter(|k| in_all.contains(k)).cloned().collect::<Vec<_>>();
    let (cb, co, ct) = (common(base), common(ours), common(theirs));
    let base_set: HashSet<&String> = base.iter().collect();
    if ct == cb || co == ct {
        return (insert(ours, theirs, &base_set), None);
    }
    if co == cb {
        return (insert(theirs, ours, &base_set), None);
    }
    let first = insert(ours, theirs, &base_set);
    let second = if report { Some(insert(theirs, ours, &base_set)) } else { None };
    (first, second)
}

/// `first` with what `other` has and it hasn't, each put after the entry it follows in `other` (past what `first` added
/// there itself, which the base doesn't have), at the start when it follows none.
fn insert(first: &[String], other: &[String], base: &HashSet<&String>) -> Vec<String> {
    let mut out: Vec<String> = first.to_vec();
    let others: HashSet<&String> = other.iter().collect();
    let mut have: HashSet<String> = out.iter().cloned().collect();
    let mut prev: Option<String> = None;
    for k in other {
        if !have.contains(k) {
            let mut at = match &prev {
                Some(p) => out.iter().position(|x| x == p).map_or(0, |i| i + 1),
                None => 0,
            };
            while at < out.len() && !base.contains(&out[at]) && !others.contains(&out[at]) {
                at += 1;
            }
            out.insert(at, k.clone());
            have.insert(k.clone());
        }
        prev = Some(k.clone());
    }
    out
}

/// Whether each of three lists holds an identity: the merged answer (a side that changed it wins; both did: alike).
pub(crate) fn present3(base: bool, ours: bool, theirs: bool) -> bool {
    if ours == theirs || base == theirs { ours } else { theirs }
}
