//! Three-way cases per kind of file: only ours changed, only theirs, both different entries, both one entry alike,
//! both one entry differently (a conflict: ours kept, theirs by choice), a delete against a change, and the renumber
//! cases. Every fixture is made up.

use super::*;

/// Merges with the numbers a fresh run gives: one above every number in use.
fn run_with(path: &str, base: &str, ours: &str, theirs: &str, choices: &[(&str, Choice)]) -> Option<Merged> {
    let choices: BTreeMap<String, Choice> = choices.iter().map(|(k, c)| (k.to_string(), *c)).collect();
    let assigned = BTreeMap::new();
    let mut alloc = |_: RefKind, used: &BTreeSet<u64>| used.iter().max().map(|m| m + 1);
    let mut numbers = Numbers { assigned: &assigned, alloc: &mut alloc };
    merge(path, base.as_bytes(), ours.as_bytes(), theirs.as_bytes(), &choices, &mut numbers)
}

fn run(path: &str, base: &str, ours: &str, theirs: &str) -> Merged {
    run_with(path, base, ours, theirs, &[]).expect("merged by entry")
}

fn text(m: &Merged) -> &str {
    std::str::from_utf8(&m.bytes).unwrap()
}

fn ids(m: &Merged) -> Vec<&str> {
    m.conflicts.iter().map(|c| c.id.as_str()).collect()
}

// ---- object data ----

const OBJ: &str = "map/objects/units/custom/h000.json";

fn unit(mods: &[&str], skin: Option<&[&str]>) -> String {
    let lines = |m: &[&str]| m.iter().map(|l| format!("      {l}")).collect::<Vec<_>>().join(",\n");
    let mut s = format!("{{\n  \"id\": \"h000\",\n  \"base\": \"hfoo\",\n  \"data\": {{\n    \"mods\": [\n{}\n    ]\n  }}", lines(mods));
    if let Some(skin) = skin {
        s.push_str(&format!(",\n  \"skin\": {{\n    \"mods\": [\n{}\n    ]\n  }}", lines(skin)));
    }
    s.push_str("\n}\n");
    s
}

const SPEED: &str = r#"{"field": "umvs", "type": "int", "value": 270}"#;
const SPEED2: &str = r#"{"field": "umvs", "type": "int", "value": 300}"#;
const SPEED3: &str = r#"{"field": "umvs", "type": "int", "value": 350}"#;
const HP: &str = r#"{"field": "uhpm", "type": "int", "value": 420}"#;
const HP2: &str = r#"{"field": "uhpm", "type": "int", "value": 500}"#;
const NAME: &str = r#"{"field": "unam", "type": "string", "value": "Made Up"}"#;

#[test]
fn object_file_cases() {
    let base = unit(&[SPEED, HP], None);
    // Only ours, only theirs: that side's file as it is.
    let ours = unit(&[SPEED2, HP], None);
    assert_eq!(text(&run(OBJ, &base, &ours, &base)), ours);
    assert_eq!(text(&run(OBJ, &base, &base, &ours)), ours);
    // Different fields: both, no conflict, in the object file's own form.
    let m = run(OBJ, &base, &unit(&[SPEED2, HP], None), &unit(&[SPEED, HP2], Some(&[NAME])));
    assert!(m.conflicts.is_empty(), "{:?}", m.conflicts);
    assert_eq!(text(&m), unit(&[SPEED2, HP2], Some(&[NAME])));
    // One field alike on both sides, another only on theirs.
    let m = run(OBJ, &base, &unit(&[SPEED2, HP], None), &unit(&[SPEED2, HP2], None));
    assert!(m.conflicts.is_empty());
    assert_eq!(text(&m), unit(&[SPEED2, HP2], None));
    // One field differently: a conflict on that field, ours kept, the rest merged.
    let (o, t) = (unit(&[SPEED2, HP], None), unit(&[SPEED3, HP2], None));
    let m = run(OBJ, &base, &o, &t);
    assert_eq!(ids(&m), ["data/mods/umvs"]);
    assert_eq!(m.conflicts[0].label, "data: mods: field umvs");
    assert!(m.conflicts[0].ours.contains("300") && m.conflicts[0].theirs.contains("350"));
    assert_eq!(text(&m), unit(&[SPEED2, HP2], None));
    let m = run_with(OBJ, &base, &o, &t, &[("data/mods/umvs", Choice::Theirs)]).unwrap();
    assert_eq!(text(&m), unit(&[SPEED3, HP2], None));
    // Deleted on one side, changed on the other: a conflict.
    let m = run(OBJ, &base, &unit(&[HP], None), &unit(&[SPEED2, HP], None));
    assert_eq!(ids(&m), ["data/mods/umvs"]);
    assert!(m.conflicts[0].reason.contains("deleted"));
    assert_eq!(text(&m), unit(&[HP], None));
    // Deleted on one side, left alone on the other: deleted.
    let m = run(OBJ, &base, &unit(&[HP], None), &unit(&[SPEED, HP2], None));
    assert!(m.conflicts.is_empty());
    assert_eq!(text(&m), unit(&[HP2], None));
}

#[test]
fn a_custom_object_both_sides_added_is_a_conflict_on_the_whole_file() {
    let (o, t) = (unit(&[SPEED], None), unit(&[HP], None));
    let m = run(OBJ, "", &o, &t);
    assert_eq!(ids(&m), [WHOLE]);
    assert_eq!(text(&m), o);
    assert_eq!(text(&run_with(OBJ, "", &o, &t, &[(WHOLE, Choice::Theirs)]).unwrap()), t);
    // The same object added on both sides: no conflict.
    assert!(run(OBJ, "", &o, &o).conflicts.is_empty());
}

#[test]
fn levelled_fields_are_entries_of_their_own() {
    let path = "map/objects/abilities/original/AHbz~c.json";
    let f = |l1: u32, l2: u32| {
        format!(
            "{{\n  \"base\": \"AHbz\",\n  \"data\": {{\n    \"end\": \"AHbz\",\n    \"mods\": [\n      {{\"field\": \"Hbz1\", \"type\": \"int\", \"level\": 1, \"data\": 1, \"value\": {l1}}},\n      {{\"field\": \"Hbz1\", \"type\": \"int\", \"level\": 2, \"data\": 1, \"value\": {l2}}}\n    ]\n  }}\n}}\n"
        )
    };
    let m = run(path, &f(1, 2), &f(5, 2), &f(1, 7));
    assert!(m.conflicts.is_empty(), "{:?}", m.conflicts);
    assert_eq!(text(&m), f(5, 7));
    let m = run(path, &f(1, 2), &f(5, 2), &f(6, 2));
    assert_eq!(ids(&m), ["data/mods/Hbz1@1"]);
}

#[test]
fn objects_json_per_kind() {
    let path = "map/objects/objects.json";
    let root = |kinds: &str| format!("{{\n  \"format\": \"w3proj.objectfolders/1\",\n  \"files\": {{\n{kinds}\n  }}\n}}\n");
    let base = root("    \"units\": {\"data\": 3}");
    let o = root("    \"units\": {\"data\": 3, \"skin\": 3}");
    let t = root("    \"units\": {\"data\": 3},\n    \"items\": {\"data\": 3}");
    let m = run(path, &base, &o, &t);
    assert!(m.conflicts.is_empty());
    assert_eq!(text(&m), root("    \"units\": {\"data\": 3, \"skin\": 3},\n    \"items\": {\"data\": 3}"));
}

// ---- order lists ----

#[test]
fn order_lists() {
    let path = "map/objects/units/custom/order.txt";
    // What each side added goes after the entry it follows there; what one side deleted goes.
    assert_eq!(text(&run(path, "a\nb\nc\n", "a\nx\nb\nc\n", "a\nb\ny\n")), "a\nx\nb\ny\n");
    // Both at one place: ours first, then theirs; every time alike.
    assert_eq!(text(&run(path, "a\nb\n", "a\nx\nb\n", "a\ny\nb\n")), "a\nx\ny\nb\n");
    assert_eq!(text(&run(path, "a\nb\n", "x\na\nb\n", "y\na\nb\n")), "x\ny\na\nb\n");
    // One side reordered, the other added: the new order with the addition after the entry it follows.
    assert_eq!(text(&run(path, "a\nb\nc\n", "c\nb\na\n", "a\nb\nc\nd\n")), "c\nd\nb\na\n");
    // Both reordered differently: a conflict, ours' order kept; theirs by choice.
    let m = run("map/triggers/order.txt", "a\nb\nc\n", "c\nb\na\n", "b\na\nc\n");
    assert_eq!(ids(&m), ["order"]);
    assert_eq!(text(&m), "c\nb\na\n");
    let m = run_with("map/triggers/order.txt", "a\nb\nc\n", "c\nb\na\n", "b\na\nc\n", &[("order", Choice::Theirs)]).unwrap();
    assert_eq!(text(&m), "b\na\nc\n");
    // The same entry added on both sides is there once.
    assert_eq!(text(&run(path, "a\n", "a\nx\n", "a\nx\nz\n")), "a\nx\nz\n");
}

// ---- placed objects ----

const UNITS: &str = "map/terrain/main/units.json";

fn placed(key: &str, entries: &[Value]) -> String {
    let mut out = serde_json::to_vec_pretty(&serde_json::json!({ key: entries })).unwrap();
    out.push(b'\n');
    String::from_utf8(out).unwrap()
}

fn u(n: u64, x: f64, hp: i64) -> Value {
    serde_json::json!({"id": "hfoo", "position": [x, 0.0, 0.0], "player": 0, "hp": hp, "editorId": n})
}

#[test]
fn placed_units_by_creation_number() {
    let base = placed("units", &[u(10001, 0.0, -1), u(10002, 64.0, -1)]);
    // Different units: both changes.
    let m = run(UNITS, &base, &placed("units", &[u(10001, 32.0, -1), u(10002, 64.0, -1)]), &placed("units", &[u(10001, 0.0, -1), u(10002, 64.0, 50)]));
    assert!(m.conflicts.is_empty());
    assert_eq!(text(&m), placed("units", &[u(10001, 32.0, -1), u(10002, 64.0, 50)]));
    // One unit, different fields: field by field.
    let m = run(UNITS, &base, &placed("units", &[u(10001, 32.0, -1), u(10002, 64.0, -1)]), &placed("units", &[u(10001, 0.0, 70), u(10002, 64.0, -1)]));
    assert!(m.conflicts.is_empty());
    assert_eq!(text(&m), placed("units", &[u(10001, 32.0, 70), u(10002, 64.0, -1)]));
    // One field differently: a conflict on it.
    let m = run(UNITS, &base, &placed("units", &[u(10001, 32.0, -1), u(10002, 64.0, -1)]), &placed("units", &[u(10001, 16.0, -1), u(10002, 64.0, -1)]));
    assert_eq!(ids(&m), ["units/10001/position"]);
    assert_eq!(m.conflicts[0].label, "unit hfoo 10001: position");
    // Deleted on one side, changed on the other.
    let m = run(UNITS, &base, &placed("units", &[u(10002, 64.0, -1)]), &placed("units", &[u(10001, 16.0, -1), u(10002, 64.0, -1)]));
    assert_eq!(ids(&m), ["units/10001"]);
    assert_eq!(text(&m), placed("units", &[u(10002, 64.0, -1)]));
    let m = run_with(UNITS, &base, &placed("units", &[u(10002, 64.0, -1)]), &placed("units", &[u(10001, 16.0, -1), u(10002, 64.0, -1)]), &[("units/10001", Choice::Theirs)]).unwrap();
    assert_eq!(text(&m), placed("units", &[u(10001, 16.0, -1), u(10002, 64.0, -1)]));
    // Each side deleted another: both gone.
    let m = run(UNITS, &base, &placed("units", &[u(10002, 64.0, -1)]), &placed("units", &[u(10001, 0.0, -1)]));
    assert_eq!(text(&m), placed("units", &[]));
}

#[test]
fn both_sides_adding_one_number_renumbers_theirs() {
    let base = placed("units", &[u(10001, 0.0, -1)]);
    let o = placed("units", &[u(10001, 0.0, -1), u(10002, 100.0, -1)]);
    let t = placed("units", &[u(10001, 0.0, -1), u(10002, 200.0, -1)]);
    let m = run(UNITS, &base, &o, &t);
    assert!(m.conflicts.is_empty(), "{:?}", m.conflicts);
    assert_eq!(m.renumbered, [Renumbered { id: "units/10002".into(), kind: RefKind::Unit, type_id: Some("hfoo".into()), from: 10002, to: 10003 }]);
    assert_eq!(text(&m), placed("units", &[u(10001, 0.0, -1), u(10002, 100.0, -1), u(10003, 200.0, -1)]));
    // Merged again with the number it gave, nothing new is asked for.
    let assigned: BTreeMap<String, u64> = [("units/10002".to_string(), 10003)].into();
    let mut none = |_: RefKind, _: &BTreeSet<u64>| None;
    let again = merge(UNITS, base.as_bytes(), o.as_bytes(), t.as_bytes(), &BTreeMap::new(), &mut Numbers { assigned: &assigned, alloc: &mut none }).unwrap();
    assert_eq!(again.bytes, m.bytes);
    // No number free: a conflict, ours kept.
    let m = merge(UNITS, base.as_bytes(), o.as_bytes(), t.as_bytes(), &BTreeMap::new(), &mut Numbers { assigned: &BTreeMap::new(), alloc: &mut none }).unwrap();
    assert_eq!(ids(&m), ["units/10002"]);
    assert_eq!(text(&m), o);
    // Both added the same unit: once.
    let m = run(UNITS, &base, &o, &o);
    assert!(m.renumbered.is_empty() && m.conflicts.is_empty());
}

#[test]
fn placed_objects_keep_fields_the_driver_does_not_know() {
    let mut a = u(10001, 0.0, -1);
    a["futureField"] = serde_json::json!({"x": [1, 2]});
    let base = placed("units", &[a.clone()]);
    let mut o = a.clone();
    o["hp"] = 5.into();
    let mut t = a.clone();
    t["futureField"] = serde_json::json!({"x": [3]});
    let m = run(UNITS, &base, &placed("units", &[o]), &placed("units", &[t]));
    let doc: Value = serde_json::from_slice(&m.bytes).unwrap();
    assert_eq!(doc["units"][0]["hp"], 5);
    assert_eq!(doc["units"][0]["futureField"], serde_json::json!({"x": [3]}));
}

#[test]
fn doodads_without_numbers_merge_as_a_group() {
    let path = "map/terrain/main/doodads.json";
    let d = |x: f64| serde_json::json!({"id": "LTlt", "position": [x, 0.0, 0.0], "editorId": 0});
    let doc = |l: &[Value]| {
        let mut out = serde_json::to_vec_pretty(&serde_json::json!({"doodads": l, "specials": []})).unwrap();
        out.push(b'\n');
        String::from_utf8(out).unwrap()
    };
    let base = doc(&[d(1.0), d(2.0), d(3.0)]);
    // Each side deleted another: both gone.
    let m = run(path, &base, &doc(&[d(2.0), d(3.0)]), &doc(&[d(1.0), d(2.0)]));
    assert!(m.conflicts.is_empty());
    assert_eq!(text(&m), doc(&[d(2.0)]));
    // Both moved the same one differently: a conflict on the group, ours kept.
    let m = run(path, &base, &doc(&[d(1.5), d(2.0), d(3.0)]), &doc(&[d(1.7), d(2.0), d(3.0)]));
    assert_eq!(ids(&m), ["doodads/unnumbered"]);
    assert_eq!(text(&m), doc(&[d(1.5), d(2.0), d(3.0)]));
    // Version-13 doodads: numbered by trailer[0], renumbered there.
    let v = |n: u64, x: f64| serde_json::json!({"id": "LTlt", "position": [x, 0.0, 0.0], "editorId": 4294967295u64, "trailer": [n, 0]});
    let m = run(path, &doc(&[v(5, 0.0)]), &doc(&[v(5, 0.0), v(6, 1.0)]), &doc(&[v(5, 0.0), v(6, 2.0)]));
    assert_eq!(m.renumbered.len(), 1);
    assert_eq!((m.renumbered[0].kind, m.renumbered[0].from, m.renumbered[0].to), (RefKind::Doodad, 6, 7));
    assert_eq!(text(&m), doc(&[v(5, 0.0), v(6, 1.0), v(7, 2.0)]));
}

#[test]
fn regions_by_index() {
    let path = "map/terrain/main/regions.json";
    let r = |i: u64, name: &str| serde_json::json!({"left": 0.0, "bottom": 0.0, "right": 64.0, "top": 64.0, "name": name, "index": i});
    let m = run(path, &placed("regions", &[r(0, "A")]), &placed("regions", &[r(0, "A"), r(1, "B")]), &placed("regions", &[r(0, "A"), r(1, "C")]));
    assert_eq!(m.renumbered.len(), 1);
    assert_eq!(m.renumbered[0].kind, RefKind::Region);
    assert_eq!(text(&m), placed("regions", &[r(0, "A"), r(1, "B"), r(2, "C")]));
}

// ---- strings ----

#[test]
fn strings_by_number() {
    let path = "map/war3map.wts";
    let s = |n: u64, t: &str| format!("STRING {n}\n{{\n{t}\n}}\n\n");
    let base = format!("{}{}", s(1, "Made Up"), s(2, "Other"));
    // Different strings: both.
    let m = run(path, &base, &format!("{}{}", s(1, "Made Up Too"), s(2, "Other")), &format!("{}{}{}", s(1, "Made Up"), s(2, "Other"), s(3, "New")));
    assert!(m.conflicts.is_empty());
    assert_eq!(text(&m), format!("{}{}{}", s(1, "Made Up Too"), s(2, "Other"), s(3, "New")));
    // One string differently: a conflict.
    let m = run(path, &base, &format!("{}{}", s(1, "A"), s(2, "Other")), &format!("{}{}", s(1, "B"), s(2, "Other")));
    assert_eq!(ids(&m), ["strings/1"]);
    // Both added string 3: theirs becomes 4.
    let m = run(path, &base, &format!("{base}{}", s(3, "Ours")), &format!("{base}{}", s(3, "Theirs")));
    assert!(m.conflicts.is_empty());
    assert_eq!(m.renumbered, [Renumbered { id: "strings/3".into(), kind: RefKind::String, type_id: None, from: 3, to: 4 }]);
    assert_eq!(text(&m), format!("{base}{}{}", s(3, "Ours"), s(4, "Theirs")));
    // A deleted string against a changed one.
    let m = run(path, &base, &s(1, "Made Up"), &format!("{}{}", s(1, "Made Up"), s(2, "Changed")));
    assert_eq!(ids(&m), ["strings/2"]);
    // A number given twice: git's text merge.
    assert!(run_with(path, &base, &format!("{base}{}", s(1, "x")), &base.replace("Other", "O"), &[]).is_none());
    // A byte order mark before the first string stays right before it, with CRLF lines and in a conflict too.
    let bom = |t: &str| format!("\u{feff}{}", t.replace('\n', "\r\n"));
    let m = run(path, &bom(&base), &bom(&format!("{}{}", s(1, "Ours"), s(2, "Other"))), &bom(&format!("{}{}", s(1, "Made Up"), s(2, "Theirs"))));
    assert!(m.conflicts.is_empty());
    assert_eq!(text(&m), bom(&format!("{}{}", s(1, "Ours"), s(2, "Theirs"))));
    let ours = bom(&format!("{}{}", s(1, "A"), s(2, "Other")));
    let m = run(path, &bom(&base), &ours, &bom(&format!("{}{}", s(1, "B"), s(2, "Changed"))));
    assert_eq!(ids(&m), ["strings/1"]);
    assert_eq!(text(&m), ours.replace("Other", "Changed"));
}

// ---- triggers ----

#[test]
fn variables_by_name() {
    let path = "map/triggers/variables.json";
    let v = |name: &str, init: &str| format!(r#"{{"name":"{name}","type":"integer","isArray":false,"arraySize":1,"initialized":true,"initialValue":"{init}","unknown":1}}"#);
    let base = format!("{}\n{}\n", v("a", "1"), v("b", "2"));
    let m = run(path, &base, &format!("{}\n{}\n{}\n", v("a", "5"), v("b", "2"), v("c", "0")), &format!("{}\n{}\n{}\n", v("a", "1"), v("b", "2"), v("d", "0")));
    assert!(m.conflicts.is_empty());
    assert_eq!(text(&m), format!("{}\n{}\n{}\n{}\n", v("a", "5"), v("b", "2"), v("c", "0"), v("d", "0")));
    let m = run(path, &base, &format!("{}\n{}\n{}\n", v("a", "1"), v("b", "2"), v("c", "0")), &format!("{}\n{}\n{}\n", v("a", "1"), v("b", "2"), v("c", "9")));
    assert_eq!(ids(&m), ["variables/c"]);
}

#[test]
fn a_gui_trigger_per_field() {
    let path = "map/triggers/Setup/Made_Up.gui.json";
    let t = |name: &str, on: bool, eca: &str| {
        format!("{{\n  \"type\": 8,\n  \"name\": \"{name}\",\n  \"description\": \"\",\n  \"isComment\": 0,\n  \"enabled\": {on},\n  \"initiallyOff\": false,\n  \"runOnInit\": false,\n  \"ecas\": [\n    {{\"kind\":0,\"name\":\"{eca}\",\"enabled\":true,\"params\":[],\"children\":[]}}\n  ]\n}}\n")
    };
    let base = t("Made Up", true, "MapInitializationEvent");
    let m = run(path, &base, &t("Made Up 2", true, "MapInitializationEvent"), &t("Made Up", false, "TimerEvent"));
    assert!(m.conflicts.is_empty());
    assert_eq!(text(&m), t("Made Up 2", false, "TimerEvent"));
    // Both changed its one event into another: a conflict on that event.
    let m = run(path, &base, &t("Made Up", true, "A"), &t("Made Up", true, "B"));
    assert_eq!(ids(&m), ["ecas/b0"]);
    assert_eq!(m.conflicts[0].label, "trigger Made Up, event 1");
    assert_eq!(text(&m), t("Made Up", true, "A"));
    assert_eq!(text(&run_with(path, &base, &t("Made Up", true, "A"), &t("Made Up", true, "B"), &[("ecas/b0", Choice::Theirs)]).unwrap()), t("Made Up", true, "B"));
    // A header field both changed names the trigger.
    assert_eq!(run(path, &base, &t("Made Up A", true, "MapInitializationEvent"), &t("Made Up B", true, "MapInitializationEvent")).conflicts[0].label, "trigger Made Up A: name");
    // Both added the trigger file: the whole file.
    assert_eq!(ids(&run(path, "", &t("x", true, "A"), &t("y", true, "A"))), [WHOLE]);
}

// ---- a GUI trigger's ECAs ----

const GUI: &str = "map/triggers/Setup/Made_Up.gui.json";

/// A GUI trigger's file as the project writes it.
fn trig(ecas: &[Value]) -> String {
    let v = serde_json::json!({"type": 8, "name": "Made Up", "description": "", "isComment": 0, "enabled": true, "initiallyOff": false, "runOnInit": false, "ecas": ecas});
    let mut s = String::new();
    crate::trigger_layout::layout(&v, "", true, &mut s);
    s.push('\n');
    s
}

fn eca(kind: u64, group: Option<u64>, name: &str, param: &str, children: &[Value]) -> Value {
    let mut v = serde_json::json!({"kind": kind, "name": name, "enabled": true, "params": [{"type": 0, "value": param}], "children": children});
    if let Some(g) = group {
        v.as_object_mut().unwrap().insert("group".into(), g.into());
        // `group` comes after `kind`, as the project writes it.
        let m = v.as_object().unwrap();
        let order = ["kind", "group", "name", "enabled", "params", "children"];
        v = Value::Object(order.iter().map(|k| (k.to_string(), m[*k].clone())).collect());
    }
    v
}

fn ev(name: &str) -> Value {
    eca(0, None, name, "0", &[])
}
fn act(name: &str, p: &str) -> Value {
    eca(2, None, name, p, &[])
}

/// The merged trigger reads back as the project reads a trigger, and passes the trigger checks.
fn valid(m: &Merged) -> String {
    let s = text(m).to_string();
    let files: BTreeMap<String, Vec<u8>> = [("map/triggers/Setup/Made_Up.gui.json".to_string(), s.clone().into_bytes())].into();
    let issues = crate::trigger_check::check(&files, None);
    assert!(issues.iter().all(|i| i.code != "malformed" && i.code != "conflict"), "{issues:?}");
    assert!(ecas_valid(&crate::json::strict_json(s.as_bytes()).unwrap()));
    s
}

#[test]
fn ecas_inserted_at_different_places_and_at_one() {
    let base = trig(&[ev("E"), act("A", "1"), act("B", "1"), act("C", "1")]);
    // Different places: both.
    let m = run(GUI, &base, &trig(&[ev("E"), act("A", "1"), act("X", "1"), act("B", "1"), act("C", "1")]), &trig(&[ev("E"), ev("F"), act("A", "1"), act("B", "1"), act("C", "1"), act("Y", "1")]));
    assert!(m.conflicts.is_empty(), "{:?}", m.conflicts);
    assert_eq!(valid(&m), trig(&[ev("E"), ev("F"), act("A", "1"), act("X", "1"), act("B", "1"), act("C", "1"), act("Y", "1")]));
    // One place: both, ours first, then theirs; the same either way the merge runs from.
    let (o, t) = (trig(&[ev("E"), act("A", "1"), act("X", "1"), act("B", "1"), act("C", "1")]), trig(&[ev("E"), act("A", "1"), act("Y", "1"), act("B", "1"), act("C", "1")]));
    let m = run(GUI, &base, &o, &t);
    assert!(m.conflicts.is_empty());
    assert_eq!(valid(&m), trig(&[ev("E"), act("A", "1"), act("X", "1"), act("Y", "1"), act("B", "1"), act("C", "1")]));
    assert_eq!(text(&run(GUI, &base, &o, &t)), text(&m));
    // The same ECA inserted alike at one place by both: once.
    let m = run(GUI, &base, &o, &trig(&[ev("E"), act("A", "1"), act("X", "1"), act("B", "1"), act("C", "1"), act("Y", "1")]));
    assert_eq!(valid(&m), trig(&[ev("E"), act("A", "1"), act("X", "1"), act("B", "1"), act("C", "1"), act("Y", "1")]));
}

#[test]
fn ecas_changed_on_both_sides() {
    let base = trig(&[ev("E"), act("A", "1"), act("B", "1"), act("C", "1")]);
    // Different ECAs changed: both.
    let m = run(GUI, &base, &trig(&[ev("E"), act("A", "2"), act("B", "1"), act("C", "1")]), &trig(&[ev("E"), act("A", "1"), act("B", "1"), act("C", "3")]));
    assert!(m.conflicts.is_empty());
    assert_eq!(valid(&m), trig(&[ev("E"), act("A", "2"), act("B", "1"), act("C", "3")]));
    // One ECA changed differently: a conflict on it only, the rest merged; ours kept, theirs by choice.
    let (o, t) = (trig(&[ev("E"), act("A", "1"), act("B", "2"), act("C", "1")]), trig(&[ev("E"), act("A", "1"), act("B", "3"), act("C", "1"), act("D", "1")]));
    let m = run(GUI, &base, &o, &t);
    assert_eq!(ids(&m), ["ecas/b2"]);
    assert_eq!(m.conflicts[0].label, "trigger Made Up, action 2");
    assert_eq!((m.conflicts[0].ours.as_str(), m.conflicts[0].theirs.as_str()), ("B(2)", "B(3)"));
    assert_eq!(valid(&m), trig(&[ev("E"), act("A", "1"), act("B", "2"), act("C", "1"), act("D", "1")]));
    let m = run_with(GUI, &base, &o, &t, &[("ecas/b2", Choice::Theirs)]).unwrap();
    assert_eq!(valid(&m), trig(&[ev("E"), act("A", "1"), act("B", "3"), act("C", "1"), act("D", "1")]));
    // One side changed it into another function, the other its parameter: a conflict on it.
    let m = run(GUI, &base, &trig(&[ev("E"), act("A", "1"), act("Q", "1"), act("C", "1")]), &t);
    assert_eq!(ids(&m), ["ecas/b2"]);
    // Alike on both: no conflict.
    let m = run(GUI, &base, &trig(&[ev("E"), act("A", "5"), act("B", "2"), act("C", "1")]), &o);
    assert!(m.conflicts.is_empty());
    assert_eq!(valid(&m), trig(&[ev("E"), act("A", "5"), act("B", "2"), act("C", "1")]));
}

#[test]
fn ecas_deleted_and_changed() {
    let base = trig(&[ev("E"), act("A", "1"), act("B", "1"), act("C", "1")]);
    let (o, t) = (trig(&[ev("E"), act("A", "1"), act("C", "1")]), trig(&[ev("E"), act("A", "1"), act("B", "5"), act("C", "1")]));
    let m = run(GUI, &base, &o, &t);
    assert_eq!(ids(&m), ["ecas/b2"]);
    assert!(m.conflicts[0].reason.contains("deleted"), "{:?}", m.conflicts[0]);
    assert_eq!(m.conflicts[0].label, "trigger Made Up, action 2");
    assert_eq!(valid(&m), o);
    assert_eq!(valid(&run_with(GUI, &base, &o, &t, &[("ecas/b2", Choice::Theirs)]).unwrap()), t);
    // Deleted on one side, left alone on the other: deleted, with the other side's change elsewhere.
    let m = run(GUI, &base, &o, &trig(&[ev("E"), act("A", "7"), act("B", "1"), act("C", "1")]));
    assert!(m.conflicts.is_empty());
    assert_eq!(valid(&m), trig(&[ev("E"), act("A", "7"), act("C", "1")]));
    // Alike ECAs: the one deleted is the one deleted, so the other side's change to it is a conflict.
    let base = trig(&[ev("E"), act("A", "1"), act("A", "2")]);
    let m = run(GUI, &base, &trig(&[ev("E"), act("A", "2")]), &trig(&[ev("E"), act("A", "9"), act("A", "2")]));
    assert_eq!(ids(&m), ["ecas/b1"]);
}

#[test]
fn ecas_moved() {
    let base = trig(&[ev("E"), act("A", "1"), act("B", "1"), act("C", "1")]);
    // Ours moved C first, theirs changed A and C: moved, both changes in.
    let m = run(GUI, &base, &trig(&[ev("E"), act("C", "1"), act("A", "1"), act("B", "1")]), &trig(&[ev("E"), act("A", "2"), act("B", "1"), act("C", "2")]));
    assert!(m.conflicts.is_empty(), "{:?}", m.conflicts);
    assert_eq!(valid(&m), trig(&[ev("E"), act("C", "2"), act("A", "2"), act("B", "1")]));
    // Both moved differently: a conflict on the order, ours kept.
    let o = trig(&[ev("E"), act("C", "1"), act("A", "1"), act("B", "1")]);
    let m = run(GUI, &base, &o, &trig(&[ev("E"), act("B", "1"), act("A", "1"), act("C", "1")]));
    assert_eq!(ids(&m), ["ecas/order"]);
    assert_eq!(m.conflicts[0].label, "trigger Made Up, the order of the ECAs");
    assert_eq!(valid(&m), o);
}

#[test]
fn ecas_nested_blocks_merge_inside() {
    let block = |cond: &str, then: &[Value], els: &[Value]| {
        let mut c = vec![eca(1, Some(0), "IsReady", cond, &[])];
        c.extend(then.iter().cloned());
        c.extend(els.iter().cloned());
        let mut v = eca(2, None, "IfThenElseMultiple", "", &c);
        v["params"] = Value::Array(Vec::new());
        v
    };
    let th = |n: &str, p: &str| eca(2, Some(1), n, p, &[]);
    let el = |n: &str, p: &str| eca(2, Some(2), n, p, &[]);
    let base = trig(&[ev("E"), block("1", &[th("T", "1")], &[el("F", "1")])]);
    // Ours: the condition and a then-action added; theirs: an else-action added and the trigger's event changed.
    let m = run(GUI, &base, &trig(&[ev("E"), block("2", &[th("T", "1"), th("T2", "1")], &[el("F", "1")])]), &trig(&[ev("E2"), block("1", &[th("T", "1")], &[el("F", "1"), el("F2", "1")])]));
    assert!(m.conflicts.is_empty(), "{:?}", m.conflicts);
    assert_eq!(valid(&m), trig(&[ev("E2"), block("2", &[th("T", "1"), th("T2", "1")], &[el("F", "1"), el("F2", "1")])]));
    // Both changed one action inside: a conflict on that one only.
    let m = run(GUI, &base, &trig(&[ev("E"), block("1", &[th("T", "2")], &[el("F", "1")])]), &trig(&[ev("E"), block("1", &[th("T", "3")], &[el("F", "9")])]));
    assert_eq!(ids(&m), ["ecas/b1/children/b1"]);
    assert_eq!(m.conflicts[0].label, "trigger Made Up, action 1 > action 1");
    assert_eq!(valid(&m), trig(&[ev("E"), block("1", &[th("T", "2")], &[el("F", "9")])]));
    // One side changed the block into a loop: what is inside goes with it (a conflict when the other changed inside).
    let mut lp = block("1", &[], &[]);
    lp["name"] = "ForLoopAMultiple".into();
    lp["children"] = Value::Array(vec![eca(2, Some(0), "T", "1", &[])]);
    let m = run(GUI, &base, &trig(&[ev("E"), lp.clone()]), &trig(&[ev("E"), block("1", &[th("T", "3")], &[el("F", "1")])]));
    assert_eq!(ids(&m), ["ecas/b1"]);
    assert_eq!(valid(&m), trig(&[ev("E"), lp]));
}

#[test]
fn ecas_keep_fields_the_driver_does_not_know() {
    let mut odd = act("B", "1");
    odd["future"] = serde_json::json!({"x": 1});
    let base = trig(&[ev("E"), act("A", "1"), odd.clone()]);
    let mut changed = odd.clone();
    changed["params"][0]["value"] = "4".into();
    let m = run(GUI, &base, &trig(&[ev("E"), act("A", "2"), odd.clone()]), &trig(&[ev("E"), act("A", "1"), changed.clone(), act("C", "1")]));
    assert!(m.conflicts.is_empty());
    assert_eq!(text(&m), trig(&[ev("E"), act("A", "2"), changed, act("C", "1")]));
}

/// Lists too long to match in time are one conflict, ours kept, and the merge doesn't take long.
#[test]
fn ecas_too_many_to_match_are_one_conflict() {
    let list = |p: &str| (0..2100).map(|i| act(&format!("A{i}"), p)).collect::<Vec<_>>();
    let (b, o, t) = (trig(&list("1")), trig(&list("2")), trig(&list("3")));
    let start = std::time::Instant::now();
    let m = run(GUI, &b, &o, &t);
    assert_eq!(ids(&m), ["ecas"]);
    assert_eq!(text(&m), o);
    assert!(start.elapsed() < std::time::Duration::from_secs(20));
}

#[test]
fn trigger_root_and_categories_per_field() {
    let path = "map/triggers/Setup/_category.json";
    let m = run(path, "{\"type\":4,\"name\":\"Setup\",\"isComment\":0,\"expanded\":1}\n", "{\"type\":4,\"name\":\"Set Up\",\"isComment\":0,\"expanded\":1}\n", "{\"type\":4,\"name\":\"Setup\",\"isComment\":0,\"expanded\":0}\n");
    assert_eq!(text(&m), "{\"type\":4,\"name\":\"Set Up\",\"isComment\":0,\"expanded\":0}\n");
    let root = |name: &str, two: &str| format!("{{\n  \"format\": \"w3proj.triggers/1\",\n  \"reforged\": true,\n  \"root\": {{\"name\":\"{name}\",\"isComment\":0,\"expanded\":1}},\n  \"importedTwice\": {two}\n}}\n");
    let m = run("map/triggers/triggers.json", &root("A", "{}"), &root("B", "{}"), &root("A", "{\"items\":[3]}"));
    assert!(m.conflicts.is_empty());
    assert_eq!(text(&m), root("B", "{\"items\":[3]}"));
}

// ---- the rest ----

#[test]
fn cameras_sounds_and_map_info() {
    let cam = |name: &str, z: f64| serde_json::json!({"name": name, "target": [0.0, 0.0], "zOffset": z});
    let doc = |l: &[Value]| {
        let mut out = serde_json::to_vec_pretty(&serde_json::json!({"format": "w3proj.cameras/1", "version": 0, "cameras": l})).unwrap();
        out.push(b'\n');
        String::from_utf8(out).unwrap()
    };
    let m = run("map/war3map.w3c.json", &doc(&[cam("A", 0.0)]), &doc(&[cam("A", 1.0)]), &doc(&[cam("A", 0.0), cam("B", 0.0)]));
    assert!(m.conflicts.is_empty());
    assert_eq!(text(&m), doc(&[cam("A", 1.0), cam("B", 0.0)]));
    let m = run("map/war3map.w3c.json", &doc(&[]), &doc(&[cam("A", 1.0)]), &doc(&[cam("A", 2.0)]));
    assert_eq!(ids(&m), ["cameras/A"]);
    let info = |name: &str, p0: &str, p1: &str| {
        let v = serde_json::json!({"format": "w3proj.mapinfo/1", "name": name, "fog": {"start": 1.0, "end": 2.0}, "players": [{"id": 0, "name": p0}, {"id": 1, "name": p1}]});
        let mut out = serde_json::to_vec_pretty(&v).unwrap();
        out.push(b'\n');
        String::from_utf8(out).unwrap()
    };
    let m = run("map/war3map.w3i.json", &info("M", "a", "b"), &info("N", "a", "b"), &info("M", "a", "c"));
    assert!(m.conflicts.is_empty());
    assert_eq!(text(&m), info("N", "a", "c"));
    let sound = |vol: u64| serde_json::json!({"name": "gg_snd_A", "volume": vol});
    let sdoc = |l: &[Value]| {
        let mut out = serde_json::to_vec_pretty(&serde_json::json!({"format": "w3proj.sounds/1", "sounds": l})).unwrap();
        out.push(b'\n');
        String::from_utf8(out).unwrap()
    };
    assert_eq!(ids(&run("map/war3map.w3s.json", &sdoc(&[sound(1)]), &sdoc(&[sound(2)]), &sdoc(&[sound(3)]))), ["sounds/gg_snd_A/volume"]);
}

#[test]
fn terrain_json_subterrains_by_name() {
    let layout = |subs: &str| {
        format!(
            "{{\n  \"format\": \"w3proj.terrain/1\",\n  \"tileset\": \"L\",\n  \"customTilesets\": 1,\n  \"ground\": [\"Ldrt\"],\n  \"cliffs\": [\"CLdi\"],\n  \"corners\": [5, 3],\n  \"offset\": [-128, -64],\n  \"w3eVersion\": 11,\n  \"trailer\": \"\",\n  \"defaultCorner\": {{\"height\": 0, \"water\": 0, \"waterBits\": 0, \"texture\": 0, \"textureBits\": 0, \"variation\": 0, \"cliffVariation\": 0, \"cliffTexture\": 15, \"layer\": 2, \"flags\": 0}},\n  \"subterrains\": [{subs}]\n}}\n"
        )
    };
    let sub = |name: &str, ranges: &str| format!("{{\"name\": \"{name}\", \"folder\": \"{name}\", \"x\": 0, \"y\": 0, \"w\": 5, \"h\": 3, \"idRange\": {ranges}}}");
    let base = layout(&sub("main", "[10000, 19999]"));
    let o = layout(&sub("main", "[[10000, 19999], [20000, 29999]]"));
    // Theirs: another default corner height, and a second subterrain.
    let t = layout(&format!("{}, {}", sub("main", "[10000, 19999]"), sub("east", "[30000, 39999]"))).replace("\"height\": 0", "\"height\": 4");
    let m = run("map/terrain/terrain.json", &base, &o, &t);
    assert!(m.conflicts.is_empty());
    let back = crate::terrain_layout::Layout::parse_unchecked(&m.bytes).unwrap();
    assert_eq!(back.subterrains.iter().map(|s| (s.name.as_str(), s.id_ranges.clone())).collect::<Vec<_>>(), [("main", vec![[10000, 19999], [20000, 29999]]), ("east", vec![[30000, 39999]])]);
    assert_eq!(back.default_corner.height, crate::terrain_layout::Layout::parse_unchecked(t.as_bytes()).unwrap().default_corner.height);
    assert_ne!(back.default_corner.height, crate::terrain_layout::Layout::parse_unchecked(base.as_bytes()).unwrap().default_corner.height);
    // Written as terrain.json's own writer writes it.
    assert_eq!(m.bytes, back.to_json().unwrap());
}

// ---- campaigns ----

#[test]
fn campaign_info_per_field_and_a_chapter_belongs_to_its_campaign() {
    let mini = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/mini-campaign");
    let base = std::fs::read_to_string(mini.join("map/war3campaign.w3f.json")).unwrap();
    let path = "maps/../map/war3campaign.w3f.json";
    let m = run(path, &base, &base.replace("\"the tests\"", "\"ours\""), &base.replace("\"A campaign for tests.\"", "\"theirs\""));
    assert!(m.conflicts.is_empty());
    assert_eq!(text(&m), base.replace("\"the tests\"", "\"ours\"").replace("\"A campaign for tests.\"", "\"theirs\""));
    // Its chapters are one entry.
    let m = run(path, &base, &base.replace("\"First Steps\"", "\"A\""), &base.replace("\"First Steps\"", "\"B\""));
    assert_eq!(ids(&m), ["chapters"]);
    // A merge its codec wouldn't take (a field of another type): the whole file, ours kept.
    let m = run(path, &base, &base.replace("\"the tests\"", "\"ours\""), &base.replace("\"fogDensity\": 0.5", "\"fogDensity\": \"thick\""));
    assert_eq!(ids(&m), [WHOLE]);

    let dir = std::env::temp_dir().join(format!("w3proj-merge-campaign-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let chapter = dir.join("maps/One.w3x");
    std::fs::create_dir_all(chapter.join("map/terrain")).unwrap();
    std::fs::write(dir.join("w3proj.toml"), "format = 1\n").unwrap();
    std::fs::write(chapter.join("w3proj.toml"), "format = 1\n").unwrap();
    assert_eq!(side::project_root(&chapter.join("map/terrain")), dir);
    assert_eq!(side::project_root(&chapter), dir);
    // A map project in a folder called maps, without a campaign above: its own.
    std::fs::remove_file(dir.join("w3proj.toml")).unwrap();
    assert_eq!(side::project_root(&chapter), chapter);
    let _ = std::fs::remove_dir_all(&dir);
    assert_eq!(side::chapter_of("maps/One.w3x/map/war3map.wts"), Some("One.w3x"));
    assert_eq!((side::chapter_of("map/war3campaign.wts"), side::chapter_of("maps/x"), side::chapter_of("maps//map/a")), (None, None, None));
}

// ---- what isn't merged here ----

#[test]
fn unknown_files_and_unreadable_sides_are_left_to_git() {
    assert!(run_with("map/war3map.j", "a", "b", "c", &[]).is_none());
    assert!(run_with("map/war3mapImported/units.json", "{}", "{\"a\":1}", "{\"b\":1}", &[]).is_none());
    assert!(run_with(UNITS, "{\"units\": []}", "{\"units\": [", "{\"units\": [1]}", &[]).is_none());
    // A known file under a project in a sub-folder.
    assert!(run_with("projects/a/map/terrain/main/units.json", "{\"units\": []}", "{\"units\": [], \"x\": 1}", "{\"units\": [], \"y\": 1}", &[]).is_some());
    assert_eq!(split_map_path("p/map/objects/units/custom/h000.json"), Some(("p/".into(), "objects/units/custom/h000.json".into(), FileKind::ObjectFile)));
    // A merged object file that wouldn't be valid (a key no object file has): the whole file is a conflict, ours kept.
    let base = unit(&[SPEED], None);
    let o = base.replace("\"base\": \"hfoo\"", "\"base\": \"hfoo\", \"x\": 1");
    let t = unit(&[HP], None);
    let m = run(OBJ, &base, &o, &t);
    assert_eq!(ids(&m), [WHOLE]);
    assert_eq!(text(&m), o);
}

// ---- references ----

#[test]
fn references_follow_a_new_number() {
    let r = Renumbered { id: "units/3".into(), kind: RefKind::Unit, type_id: Some("hfoo".into()), from: 3, to: 12 };
    let text = b"call KillUnit(gg_unit_hfoo_0003) gg_item_hfoo_0003 gg_unit_hfoo_00031 xgg_unit_hfoo_0003 gg_unit_hpea_0003 gg_unit_hfoo_003";
    assert_eq!(references(text, &r).len(), 2);
    assert_eq!(rewrite_references(text, &r), b"call KillUnit(gg_unit_hfoo_0012) gg_item_hfoo_0012 gg_unit_hfoo_00031 xgg_unit_hfoo_0003 gg_unit_hpea_0003 gg_unit_hfoo_003".to_vec());
    let s = Renumbered { id: "strings/7".into(), kind: RefKind::String, type_id: None, from: 7, to: 12 };
    assert_eq!(rewrite_references(b"TRIGSTR_007 TRIGSTR_7 TRIGSTR_70 TRIGSTR_0007x", &s), b"TRIGSTR_012 TRIGSTR_12 TRIGSTR_70 TRIGSTR_0007x".to_vec());
    let g = Renumbered { id: "regions/1".into(), kind: RefKind::Region, type_id: None, from: 1, to: 2 };
    let units = placed("units", &[serde_json::json!({"id": "nwgt", "waygate": 1, "editorId": 5}), serde_json::json!({"id": "nwgt", "waygate": 3, "editorId": 6})]);
    let (n, out) = waygates(units.as_bytes(), &g, true).unwrap();
    assert_eq!(n, 1);
    let doc: Value = serde_json::from_slice(&out.unwrap()).unwrap();
    assert_eq!((doc["units"][0]["waygate"].as_u64(), doc["units"][1]["waygate"].as_u64()), (Some(2), Some(3)));
}

// ---- the side file ----

#[test]
fn the_driver_records_conflicts_and_settling_takes_them_out() {
    let dir = std::env::temp_dir().join(format!("w3proj-merge-side-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let project = dir.join("proj");
    std::fs::create_dir_all(project.join("map/objects/units/custom")).unwrap();
    std::fs::write(project.join("w3proj.toml"), "format = 1\n").unwrap();
    let base = unit(&[SPEED, HP], None);
    let (o, t) = (unit(&[SPEED2, HP], None), unit(&[SPEED3, HP2], None));
    let path = "proj/map/objects/units/custom/h000.json";
    let d = side::drive(&dir, path, base.as_bytes(), o.as_bytes(), t.as_bytes(), &side::Origin::default()).unwrap().unwrap();
    assert_eq!((d.conflicts, d.file.as_str()), (1, "map/objects/units/custom/h000.json"));
    assert_eq!(d.project, project);
    // What git would write: the merged file, ours' value kept.
    let file = project.join("map/objects/units/custom/h000.json");
    std::fs::write(&file, &d.bytes).unwrap();
    let list = side::entries(&project).unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!((list[0].kind, list[0].id.as_str()), ("conflict", "data/mods/umvs"));
    // Settled as theirs: the file with theirs' value, the side file gone, the file to add.
    let s = side::settle(&project, "map/objects/units/custom/h000.json", &["data/mods/umvs".into()], Choice::Theirs).unwrap();
    assert_eq!((s.remaining, s.side_file, s.done.as_slice()), (0, false, ["map/objects/units/custom/h000.json".to_string()].as_slice()));
    assert_eq!(std::fs::read_to_string(&file).unwrap(), unit(&[SPEED3, HP2], None));
    assert!(!project.join(side::SIDE_FILE).exists());
    // A file edited since the merge isn't settled.
    side::drive(&dir, path, base.as_bytes(), o.as_bytes(), t.as_bytes(), &side::Origin::default()).unwrap().unwrap();
    std::fs::write(&file, "edited").unwrap();
    assert!(side::settle(&project, "map/objects/units/custom/h000.json", &["data/mods/umvs".into()], Choice::Ours).unwrap_err().to_string().contains("isn't as the merge left it"));
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "edited");
    // Forget takes it out as it is.
    assert!(!side::forget(&project, "map/objects/units/custom/h000.json").unwrap().side_file);
    // A clean merge of the file takes a former record out; a side file that can't be read stops the driver.
    side::drive(&dir, path, base.as_bytes(), o.as_bytes(), t.as_bytes(), &side::Origin::default()).unwrap();
    assert!(project.join(side::SIDE_FILE).exists());
    side::drive(&dir, path, base.as_bytes(), o.as_bytes(), base.as_bytes(), &side::Origin::default()).unwrap().unwrap();
    assert!(!project.join(side::SIDE_FILE).exists());
    std::fs::create_dir_all(project.join("build")).unwrap();
    std::fs::write(project.join(side::SIDE_FILE), "{not json").unwrap();
    assert!(side::drive(&dir, path, base.as_bytes(), o.as_bytes(), t.as_bytes(), &side::Origin::default()).is_err());
    assert_eq!(std::fs::read_to_string(project.join(side::SIDE_FILE)).unwrap(), "{not json");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn the_driver_gives_a_free_number_of_the_subterrain() {
    let dir = std::env::temp_dir().join(format!("w3proj-merge-number-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("map/terrain/main")).unwrap();
    std::fs::create_dir_all(dir.join("map/terrain/east")).unwrap();
    std::fs::write(dir.join("w3proj.toml"), "format = 1\n").unwrap();
    let layout = "{\n  \"format\": \"w3proj.terrain/1\",\n  \"tileset\": \"L\",\n  \"customTilesets\": 1,\n  \"ground\": [\"Ldrt\"],\n  \"cliffs\": [\"CLdi\"],\n  \"corners\": [5, 3],\n  \"offset\": [-128, -64],\n  \"w3eVersion\": 11,\n  \"trailer\": \"\",\n  \"defaultCorner\": {\"height\": 0, \"water\": 0, \"waterBits\": 0, \"texture\": 0, \"textureBits\": 0, \"variation\": 0, \"cliffVariation\": 0, \"cliffTexture\": 15, \"layer\": 2, \"flags\": 0},\n  \"objects\": {\"units\": {\"magic\": \"W3do\"}},\n  \"dooHeader\": {\"doodadsVersion\": 8, \"doodadsSubversion\": 11, \"unitsVersion\": 8, \"unitsSubversion\": 11, \"skinIds\": true},\n  \"subterrains\": [{\"name\": \"main\", \"folder\": \"main\", \"x\": 0, \"y\": 0, \"w\": 3, \"h\": 3, \"idRange\": [10000, 19999]}, {\"name\": \"east\", \"folder\": \"east\", \"x\": 2, \"y\": 0, \"w\": 3, \"h\": 3, \"idRange\": [20000, 29999]}]\n}\n";
    std::fs::write(dir.join("map/terrain/terrain.json"), layout).unwrap();
    // The working tree (ours): 10000 and 10002 in main, 10001 moved over the seam into east.
    let o = placed("units", &[u(10000, 0.0, -1), u(10002, 1.0, -1)]);
    std::fs::write(dir.join("map/terrain/main/units.json"), &o).unwrap();
    std::fs::write(dir.join("map/terrain/east/units.json"), placed("units", &[u(10001, 300.0, -1)])).unwrap();
    let base = placed("units", &[u(10000, 0.0, -1)]);
    let t = placed("units", &[u(10000, 0.0, -1), u(10002, 2.0, -1)]);
    let d = side::drive(&dir, "map/terrain/main/units.json", base.as_bytes(), o.as_bytes(), t.as_bytes(), &side::Origin::default()).unwrap().unwrap();
    assert_eq!(d.renumbered.len(), 1);
    assert_eq!(d.renumbered[0].to, 10003, "10001 is east's");
    assert_eq!(side::entries(&dir).unwrap()[0].kind, "renumbered");
    let s = side::references_followed(&dir, &[("map/terrain/main/units.json".into(), "units/10002".into())]).unwrap();
    assert_eq!((s.remaining, s.side_file), (0, false));
    let _ = std::fs::remove_dir_all(&dir);
}

/// The project's own files written again by the driver's writers come back as they are: the driver doesn't reformat
/// what it merges. The mini map's trigger and data files, and an object file and terrain.json as unpack writes them.
#[test]
fn the_writers_keep_the_files_form() {
    let mini = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/mini-map/map");
    let mut files: Vec<(String, String)> = ["triggers/triggers.json", "triggers/Foo_Setup/Foo_Init.gui.json", "triggers/Foo_Setup/Foo_Branch.gui.json", "triggers/Foo_Setup/_category.json", "triggers/Foo_Setup/A_note.comment.json", "war3map.w3i.json", "war3map.w3s.json", "war3map.w3c.json"]
        .iter()
        .map(|rel| (rel.to_string(), std::fs::read_to_string(mini.join(rel)).unwrap()))
        .collect();
    files.push(("objects/units/custom/h000.json".into(), unit(&[SPEED, HP], Some(&[NAME]))));
    files.push(("objects/abilities/original/AHbz~c.json".into(), "{\n  \"base\": \"AHbz\",\n  \"data\": {\n    \"end\": \"AHbz\",\n    \"mods\": [\n      {\"field\": \"Hbz1\", \"type\": \"int\", \"level\": 1, \"data\": 1, \"value\": 8}\n    ]\n  },\n  \"skin\": {}\n}\n".into()));
    files.push(("terrain/main/units.json".into(), placed("units", &[u(10001, 0.5, -1)])));
    for (rel, text) in files {
        let kind = kind_of(&rel).unwrap();
        let v = crate::json::strict_json(text.as_bytes()).unwrap();
        assert_eq!(String::from_utf8(write_json(kind, &rel, &v).unwrap()).unwrap(), text, "{rel}");
    }
    // Line files and strings: each side's lines and pieces are kept as they are (a change on both sides).
    let text = std::fs::read_to_string(mini.join("war3map.wts")).unwrap();
    let theirs = text.replace("the tests", "the tests too");
    let m = run("map/war3map.wts", &format!("{text}STRING 99\n{{\nx\n}}\n"), &text, &theirs);
    assert_eq!(std::str::from_utf8(&m.bytes).unwrap(), theirs);
}
