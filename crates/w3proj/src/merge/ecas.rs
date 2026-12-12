//! A GUI trigger's ECAs (`ecas`: its events, conditions and actions; nested ones, an if/then/else's blocks and a loop's
//! actions, under an ECA's `children`) merged three-way as ordered lists (`super`).
//!
//! The files carry no identity of an ECA, so each side's list is matched against the base's: first the longest common
//! subsequence of ECAs equal as a whole (the anchors); then ECAs equal as a whole somewhere else (moved); then, between
//! two anchors, the longest common subsequence of ECAs of one function (kind, group and name: their parameters
//! changed); what is left there is paired by position, one kind and group with the same (changed into another
//! function). Position breaks ties: of alike ECAs, the earlier meets the earlier. The merged order is `order3`'s over
//! those identities: what one side inserted goes after the ECA it follows there; both sides inserting at one place
//! keeps ours' first, then theirs'; one ECA both inserted alike at one place is kept once; both moving differently is
//! a conflict on the order.
//!
//! One ECA: what one side changed is taken; both changing its own fields (parameters, enabled, a field the driver
//! doesn't know) differently, or one deleting what the other changed, is a conflict on that ECA only ("trigger X,
//! action 3"), settled as ours or theirs as any other. Its `children` merge as a list of their own when it is the same
//! function in all three versions; otherwise they go with it, as part of it, so a block is never put under a function
//! that hasn't it.

use std::collections::{HashMap, HashSet};

use serde_json::{Map, Value};

use super::engine::{cut, order3, value3, Ctx};

/// Above this many cells a longest common subsequence isn't looked for: the list is one conflict then.
const MAX_CELLS: usize = 4_000_000;

/// An ECA's function: kind, group and name.
fn function(v: &Value) -> [Option<&Value>; 3] {
    [v.get("kind"), v.get("group"), v.get("name")]
}

/// An ECA's place: kind and group.
fn place(v: &Value) -> [Option<&Value>; 2] {
    [v.get("kind"), v.get("group")]
}

fn kind_word(v: &Value) -> &'static str {
    match v.get("kind").and_then(Value::as_u64) {
        Some(0) => "event",
        Some(1) => "condition",
        Some(2) => "action",
        _ => "ECA",
    }
}

/// What the ECA at `i` of a list is called: its kind and number among those of its kind there (from 1).
fn numbered(list: &[Value], i: usize) -> String {
    let k = list[i].get("kind");
    let n = list[..i].iter().filter(|v| v.get("kind") == k).count() + 1;
    format!("{} {n}", kind_word(&list[i]))
}

/// An ECA as a conflict shows it: its function and parameters, short.
fn shown(v: Option<&Value>) -> String {
    let Some(v) = v else { return "(absent)".into() };
    let params = v.get("params").and_then(Value::as_array).map(|p| p.iter().map(|p| p.get("value").and_then(Value::as_str).map_or_else(|| p.to_string(), str::to_string)).collect::<Vec<_>>().join(", ")).unwrap_or_default();
    let mut s = format!("{}({params})", v.get("name").and_then(Value::as_str).unwrap_or("?"));
    if v.get("enabled") == Some(&Value::Bool(false)) {
        s.push_str(" (disabled)");
    }
    if let Some(n) = v.get("children").and_then(Value::as_array).map(Vec::len).filter(|n| *n > 0) {
        s.push_str(&format!(" with {n} inside"));
    }
    cut(&s)
}

/// The pairs (`a`'s, `b`'s) of the longest common subsequence of two lists of indices under `eq`, the earliest where
/// several are as long; None when it would take too long.
fn lcs(a: &[usize], b: &[usize], eq: &dyn Fn(usize, usize) -> bool) -> Option<Vec<(usize, usize)>> {
    let mut pre = 0;
    while pre < a.len() && pre < b.len() && eq(a[pre], b[pre]) {
        pre += 1;
    }
    let mut suf = 0;
    while suf < a.len() - pre && suf < b.len() - pre && eq(a[a.len() - 1 - suf], b[b.len() - 1 - suf]) {
        suf += 1;
    }
    let (ma, mb) = (&a[pre..a.len() - suf], &b[pre..b.len() - suf]);
    let (n, m) = (ma.len(), mb.len());
    if (n + 1).saturating_mul(m + 1) > MAX_CELLS {
        return None;
    }
    // dp[i][j]: the length of the longest common subsequence of ma[i..] and mb[j..].
    let w = m + 1;
    let mut dp = vec![0u32; (n + 1) * w];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            dp[i * w + j] = if eq(ma[i], mb[j]) { dp[(i + 1) * w + j + 1] + 1 } else { dp[(i + 1) * w + j].max(dp[i * w + j + 1]) };
        }
    }
    let mut out: Vec<(usize, usize)> = (0..pre).map(|k| (a[k], b[k])).collect();
    let (mut i, mut j) = (0, 0);
    while i < n && j < m {
        if eq(ma[i], mb[j]) && dp[i * w + j] == dp[(i + 1) * w + j + 1] + 1 {
            out.push((ma[i], mb[j]));
            i += 1;
            j += 1;
        } else if dp[(i + 1) * w + j] >= dp[i * w + j + 1] {
            i += 1;
        } else {
            j += 1;
        }
    }
    out.extend((0..suf).map(|k| (a[a.len() - suf + k], b[b.len() - suf + k])));
    Some(out)
}

/// Which ECA of the base each of a side's is (see the module); None when it would take too long.
fn matching(base: &[Value], side: &[Value]) -> Option<Vec<Option<usize>>> {
    let mut m: Vec<Option<usize>> = vec![None; side.len()];
    let mut used = vec![false; base.len()];
    let anchors = lcs(&(0..base.len()).collect::<Vec<_>>(), &(0..side.len()).collect::<Vec<_>>(), &|i, j| base[i] == side[j])?;
    for &(i, j) in &anchors {
        m[j] = Some(i);
        used[i] = true;
    }
    // Moved: equal as a whole, somewhere else (the earliest left of alike ones).
    let mut left: HashMap<String, std::collections::VecDeque<usize>> = HashMap::new();
    for i in (0..base.len()).filter(|&i| !used[i]) {
        left.entry(base[i].to_string()).or_default().push_back(i);
    }
    for j in 0..side.len() {
        if m[j].is_none() {
            if let Some(i) = left.get_mut(&side[j].to_string()).and_then(|q| q.pop_front()) {
                m[j] = Some(i);
                used[i] = true;
            }
        }
    }
    // Between two anchors: changed.
    let mut from = (0, 0);
    for &(ai, aj) in anchors.iter().chain(std::iter::once(&(base.len(), side.len()))) {
        let gb: Vec<usize> = (from.0..ai).filter(|&i| !used[i]).collect();
        let gs: Vec<usize> = (from.1..aj).filter(|&j| m[j].is_none()).collect();
        from = (ai + 1, aj + 1);
        if gb.is_empty() || gs.is_empty() {
            continue;
        }
        let pairs = lcs(&gb, &gs, &|i, j| function(&base[i]) == function(&side[j]))?;
        for &(i, j) in &pairs {
            m[j] = Some(i);
            used[i] = true;
        }
        // Between two of those: by position, one place with the same.
        let mut sub = (0, 0);
        for &(pi, pj) in pairs.iter().chain(std::iter::once(&(usize::MAX, usize::MAX))) {
            let sb: Vec<usize> = gb.iter().copied().filter(|&i| i >= sub.0 && i < pi && !used[i]).collect();
            let ss: Vec<usize> = gs.iter().copied().filter(|&j| j >= sub.1 && j < pj && m[j].is_none()).collect();
            sub = (pi.saturating_add(1), pj.saturating_add(1));
            let mut next = 0;
            for j in ss {
                if let Some(k) = (next..sb.len()).find(|&k| place(&base[sb[k]]) == place(&side[j])) {
                    m[j] = Some(sb[k]);
                    used[sb[k]] = true;
                    next = k + 1;
                }
            }
        }
    }
    Some(m)
}

/// Whether a list's ECAs are in the order of their `key` (kind at the top, group inside an ECA), each having one.
fn sorted_by(list: &[Value], key: &str) -> bool {
    let keys: Option<Vec<u64>> = list.iter().map(|v| v.get(key).and_then(Value::as_u64)).collect();
    keys.is_some_and(|k| k.windows(2).all(|w| w[0] <= w[1]))
}

/// A trigger's ECAs (`id`, `label`: the list's, "trigger X: ecas") merged; None when they are too many to match (the
/// caller takes the list as one conflict then).
pub(crate) fn ecas3(ctx: &mut Ctx, id: &str, label: &str, base: &[Value], ours: &[Value], theirs: &[Value]) -> Option<Vec<Value>> {
    let label = label.trim_start_matches(": ");
    let trigger = label.strip_suffix(": ecas").unwrap_or(label);
    list3(ctx, id, &|n| if trigger.is_empty() { n.to_string() } else { format!("{trigger}, {n}") }, "kind", base, ours, theirs)
}

/// One list of ECAs: `name` says what an ECA of it is called from its number ("action 3"); `key` is what the list is
/// kept in the order of when all three versions are.
fn list3(ctx: &mut Ctx, id: &str, name: &dyn Fn(&str) -> String, key: &str, base: &[Value], ours: &[Value], theirs: &[Value]) -> Option<Vec<Value>> {
    let (mo, mt) = (matching(base, ours)?, matching(base, theirs)?);
    let ours_ids: Vec<String> = mo.iter().enumerate().map(|(j, m)| m.map_or_else(|| format!("o{j}"), |i| format!("b{i}"))).collect();
    // The base's ECA an inserted one follows on its side.
    let follows = |m: &[Option<usize>], at: usize| m[..at].iter().rev().find_map(|x| *x);
    let mut claimed: HashSet<usize> = HashSet::new();
    let theirs_ids: Vec<String> = mt
        .iter()
        .enumerate()
        .map(|(k, m)| match m {
            Some(i) => format!("b{i}"),
            None => {
                // One both sides inserted alike at one place is one.
                let after = follows(&mt, k);
                match (0..ours.len()).find(|&j| mo[j].is_none() && !claimed.contains(&j) && ours[j] == theirs[k] && follows(&mo, j) == after) {
                    Some(j) => {
                        claimed.insert(j);
                        format!("o{j}")
                    }
                    None => format!("t{k}"),
                }
            }
        })
        .collect();
    let base_ids: Vec<String> = (0..base.len()).map(|i| format!("b{i}")).collect();
    let order = match order3(&base_ids, &ours_ids, &theirs_ids, true) {
        (order, None) => order,
        (order, Some(other)) => {
            // Each ECA by its function's name, as the side that has it calls it.
            let at = |ids: &[String], l: &[Value], k: &String| ids.iter().position(|x| x == k).map(|p| l[p].get("name").and_then(Value::as_str).unwrap_or("?").to_string());
            let names = |o: &[String]| o.iter().filter_map(|k| at(&ours_ids, ours, k).or_else(|| at(&theirs_ids, theirs, k))).collect::<Vec<_>>().join(", ");
            let shown = |o: Option<&Vec<String>>| cut(&o.map(|o| names(o)).unwrap_or_default());
            ctx.conflict(&format!("{id}/order"), &name("the order of the ECAs"), true, Some(&order), Some(&other), &shown).unwrap_or(order)
        }
    };
    let index = |ids: &[String]| ids.iter().enumerate().map(|(p, k)| (k.clone(), p)).collect::<HashMap<String, usize>>();
    let (io, it) = (index(&ours_ids), index(&theirs_ids));
    let mut out = Vec::new();
    for k in &order {
        let (o, t) = (io.get(k).map(|&j| &ours[j]), it.get(k).map(|&j| &theirs[j]));
        let b = k.strip_prefix('b').and_then(|i| i.parse::<usize>().ok()).and_then(|i| base.get(i));
        if b.is_none() {
            // Inserted by one side (or both alike).
            out.extend(o.or(t).cloned());
            continue;
        }
        let i: usize = k[1..].parse().expect("a base id");
        let label = name(&match io.get(k) {
            Some(&j) => numbered(ours, j),
            None => numbered(base, i),
        });
        if let Some(v) = entry3(ctx, &format!("{id}/{k}"), &label, b, o, t) {
            out.push(v);
        }
    }
    if [base, ours, theirs].iter().all(|l| sorted_by(l, key)) {
        out.sort_by_key(|v| v.get(key).and_then(Value::as_u64));
    }
    Some(out)
}

/// An ECA's fields but its `children`.
fn own(m: &Map<String, Value>) -> Map<String, Value> {
    m.iter().filter(|(k, _)| *k != "children").map(|(k, v)| (k.clone(), v.clone())).collect()
}

/// One ECA of the base merged with what each side has of it.
fn entry3(ctx: &mut Ctx, id: &str, label: &str, base: Option<&Value>, ours: Option<&Value>, theirs: Option<&Value>) -> Option<Value> {
    if ours == theirs || base == theirs {
        return ours.cloned();
    }
    if base == ours {
        return theirs.cloned();
    }
    if let (Some(Value::Object(b)), Some(Value::Object(o)), Some(Value::Object(t))) = (base, ours, theirs) {
        let same = function(base?) == function(ours?) && function(ours?) == function(theirs?);
        let kids = |m: &Map<String, Value>| m.get("children").and_then(Value::as_array).cloned();
        if let (true, Some(cb), Some(co), Some(ct)) = (same, kids(b), kids(o), kids(t)) {
            let (ob, oo, ot) = (own(b), own(o), own(t));
            let fields = if oo == ot || ob == ot {
                oo
            } else if ob == oo {
                ot
            } else {
                // Both changed the ECA itself: a conflict on it, its blocks merged all the same.
                own(ctx.conflict(id, label, true, ours, theirs, &shown)?.as_object()?)
            };
            let cid = format!("{id}/children");
            let children = match list3(ctx, &cid, &|n| format!("{label} > {n}"), "group", &cb, &co, &ct) {
                Some(c) => Value::Array(c),
                None => value3(ctx, &cid, &format!("{label}: what is inside it"), Some(&Value::Array(cb)), Some(&Value::Array(co)), Some(&Value::Array(ct)))?,
            };
            // In ours' order of fields, `children` where ours has it.
            let mut out = Map::new();
            for k in o.keys() {
                if k == "children" {
                    out.insert(k.clone(), children.clone());
                } else if let Some(v) = fields.get(k) {
                    out.insert(k.clone(), v.clone());
                }
            }
            for (k, v) in fields {
                if !out.contains_key(&k) {
                    out.insert(k, v);
                }
            }
            return Some(Value::Object(out));
        }
    }
    ctx.conflict(id, label, base.is_some(), ours, theirs, &shown)
}
