//! The Rust half of the shared hostile-input corpus (`tests/fixtures/hostile/`, written by
//! `app/scripts/hostile-corpus.mjs` from `app/src/lib/testhelpers/hostilecorpus.ts`): every file of each format is
//! read by the Rust parser and must give what the format's `expect.json` says, which the TypeScript parsers are held
//! to as well (`app/src/lib/hostilecorpus.test.ts`). So the two read each file alike: both refuse it, or both accept
//! it with the same result. A case failing here is a file the two sides read differently: one of them is wrong.
//!
//! The output of a reader is a canonical text of what it read (JSON with sorted keys, hex for bytes), kept in
//! expect.json as it is when short and as its FNV-1a hash otherwise, exactly as hostilecorpus.ts writes it.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};
use w3proj::triggerdata::TriggerData;
use w3proj::{lossless, paths, w3e, wct, wtg, wts};

fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/hostile")
}

/// JSON with every object's keys sorted (serde_json keeps insertion order here: `preserve_order`), written as
/// JavaScript's `JSON.stringify` writes it.
fn canonical(v: Value) -> String {
    fn sort(v: Value) -> Value {
        match v {
            Value::Array(a) => Value::Array(a.into_iter().map(sort).collect()),
            Value::Object(o) => {
                let sorted: BTreeMap<String, Value> = o.into_iter().map(|(k, v)| (k, sort(v))).collect();
                Value::Object(sorted.into_iter().collect())
            }
            v => v,
        }
    }
    serde_json::to_string(&sort(v)).unwrap()
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// hostilecorpus.ts `digest`: the output itself when it is at most 160 characters (UTF-16 units, as JavaScript counts
/// them), else its FNV-1a hash and length in bytes.
fn digest(out: &str) -> String {
    if out.encode_utf16().count() <= 160 {
        return out.to_string();
    }
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in out.as_bytes() {
        h = (h ^ b as u64).wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("fnv1a64:{h:016x}:{}", out.len())
}

/// hostilecorpus.ts `numText`: a string table's number as whole digits, "inf" past the largest double.
fn num_text(n: f64) -> String {
    if n.is_finite() {
        format!("{n}")
    } else {
        "inf".into()
    }
}

type Reader = fn(&[u8], &Value, &TriggerData) -> Result<String, String>;

fn utf8(b: &[u8]) -> Result<&str, String> {
    std::str::from_utf8(b).map_err(|e| e.to_string())
}

fn read_w3e(b: &[u8], _: &Value, _: &TriggerData) -> Result<String, String> {
    let text = w3e::to_text(b).map_err(|e| e.to_string())?;
    String::from_utf8(text).map_err(|e| e.to_string())
}

fn read_w3e_text(b: &[u8], _: &Value, _: &TriggerData) -> Result<String, String> {
    w3e::from_text(b).map(|out| hex(&out)).map_err(|e| e.to_string())
}

fn read_wtg(b: &[u8], _: &Value, data: &TriggerData) -> Result<String, String> {
    let f = wtg::parse(b, data).map_err(|e| e.to_string())?;
    Ok(canonical(serde_json::to_value(f).unwrap()))
}

/// `wct::parse`, then the count of texts that `trigger_layout` holds it to (one per trigger with a text slot).
fn read_wct(b: &[u8], params: &Value, _: &TriggerData) -> Result<String, String> {
    let w = wct::parse(b).map_err(|e| e.to_string())?;
    let slots = params["triggers"].as_u64().unwrap_or(0) as usize;
    if w.texts.len() != slots {
        return Err(format!("{} texts for {slots} triggers", w.texts.len()));
    }
    Ok(canonical(json!({
        "reforged": w.reforged,
        "version": w.version,
        "comment": w.comment,
        "header": w.header.flatten(),
        "texts": w.texts,
    })))
}

fn read_wts(b: &[u8], _: &Value, _: &TriggerData) -> Result<String, String> {
    let strings = wts::strings(&lossless::decode(b));
    let list: Vec<Value> = strings.into_iter().map(|(n, t)| json!([num_text(n.value()), t])).collect();
    Ok(canonical(Value::Array(list)))
}

fn read_lossless(b: &[u8], _: &Value, _: &TriggerData) -> Result<String, String> {
    let s = lossless::decode(b);
    if lossless::encode(&s) != b {
        return Err("the bytes don't come back".into());
    }
    Ok(hex(s.as_bytes()))
}

fn read_triggerdata(b: &[u8], params: &Value, _: &TriggerData) -> Result<String, String> {
    let d = TriggerData::parse(utf8(b)?);
    let mut out = serde_json::Map::new();
    for q in params["queries"].as_array().into_iter().flatten().filter_map(Value::as_str) {
        out.insert(q.to_string(), json!((0..4).map(|k| d.arg_count(k, q)).collect::<Vec<_>>()));
    }
    Ok(canonical(Value::Object(out)))
}

fn read_archivepath(b: &[u8], params: &Value, _: &TriggerData) -> Result<String, String> {
    let s = utf8(b)?;
    if params["dir"] == "project" {
        return Ok(canonical(json!([paths::to_archive_name(s)])));
    }
    let path = paths::to_project_path(s);
    let back = paths::to_archive_name(&path);
    Ok(canonical(json!([path, back])))
}

/// Every format of the corpus and its Rust reader (hostilecorpus.ts `FORMATS`). A folder of another name fails the
/// test: a new format needs its Rust reader here.
const READERS: &[(&str, Reader)] = &[
    ("w3e", read_w3e),
    ("w3e-text", read_w3e_text),
    ("wtg", read_wtg),
    ("wct", read_wct),
    ("wts", read_wts),
    ("lossless", read_lossless),
    ("triggerdata", read_triggerdata),
    ("archivepath", read_archivepath),
];

fn trigger_data() -> TriggerData {
    let text = std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/TriggerData.txt")).unwrap();
    TriggerData::parse(&text)
}

/// The cases of `format` the reader reads differently from expect.json, described.
fn disagreements(format: &str, read: Reader, data: &TriggerData) -> Vec<String> {
    let dir = root().join(format);
    let doc: Value = serde_json::from_slice(&std::fs::read(dir.join("expect.json")).unwrap()).unwrap();
    let cases = doc["cases"].as_object().unwrap_or_else(|| panic!("{format}/expect.json has no cases"));
    let mut out = Vec::new();
    for (name, want) in cases {
        let input = std::fs::read(dir.join(format!("{name}.bin"))).unwrap_or_else(|e| panic!("{format}/{name}.bin: {e}"));
        let got = read(&input, &want["params"], data).map(|o| digest(&o));
        let about = want["about"].as_str().unwrap_or("");
        let ok = want["ok"].as_bool().unwrap();
        let same = match (&got, ok) {
            (Ok(o), true) => Some(o.as_str()) == want["out"].as_str(),
            (Err(_), false) => true,
            _ => false,
        };
        if !same {
            let rust = match &got {
                Ok(o) => format!("accepts it as {o}"),
                Err(e) => format!("refuses it ({e})"),
            };
            let ts = if ok { format!("accepted as {}", want["out"]) } else { "refused".into() };
            out.push(format!("{format}/{name} ({about}): Rust {rust}, expect.json (the TypeScript's reading) says {ts}"));
        }
    }
    out
}

/// Cases the two sides still read differently when the corpus came in, each fixed by a commit of its own that takes
/// it off this list (and gone with the last of them).
const KNOWN: &[&str] = &[
    "w3e/column",
    "w3e-text/cr-cr-lf",
    "w3e-text/version-plus",
    "w3e-text/version-spaces",
    "w3e-text/custom-plus",
    "w3e-text/corners-plus",
    "w3e-text/offset-big",
    "w3e-text/offset-bits-plus",
    "w3e-text/offset-bits-long",
    "w3e-text/tileset-umlaut",
    "w3e-text/id-umlaut-3",
    "w3e-text/id-umlaut-4",
    "w3e-text/run-plus",
    "wtg/depth-over",
    "wtg/depth-far",
    "wtg/children-over",
    "wtg/flag-2",
    "wtg/variable-flag-7",
    "wtg/reforged-flip-8",
    "wct/classic-fewer-triggers",
    "wct/classic-more-triggers",
    "wct/version-2",
    "wct/classic-trailing",
    "wct/unterminated",
    "wct/classic-1-flip-1",
    "wct/classic-1-flip-3",
    "triggerdata/bom",
    "triggerdata/unclosed-section",
    "triggerdata/feff-arg",
    "triggerdata/nel-arg",
    "archivepath/project-2",
];

#[test]
fn rust_parsers_read_every_file_of_the_shared_corpus_as_the_typescript_does() {
    let data = trigger_data();
    let problems: Vec<String> = READERS.iter().flat_map(|(f, read)| disagreements(f, *read, &data)).collect();
    let unknown: Vec<&String> = problems.iter().filter(|p| !KNOWN.iter().any(|k| p.starts_with(&format!("{k} ")))).collect();
    let fixed: Vec<&&str> = KNOWN.iter().filter(|k| !problems.iter().any(|p| p.starts_with(&format!("{k} ")))).collect();
    assert!(unknown.is_empty(), "{} files read differently:\n{}", unknown.len(), unknown.iter().map(|s| s.as_str()).collect::<Vec<_>>().join("\n"));
    assert!(fixed.is_empty(), "read alike now, take them off KNOWN: {fixed:?}");
}

#[test]
fn every_folder_of_the_corpus_has_a_rust_reader() {
    let mut folders: Vec<String> = std::fs::read_dir(root())
        .unwrap()
        .filter_map(|e| e.ok())
        .filter(|e| e.path().is_dir())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    folders.sort();
    let mut known: Vec<String> = READERS.iter().map(|(f, _)| f.to_string()).collect();
    known.sort();
    assert_eq!(folders, known);
}

/// The comparison has to be able to fail: a reader that refuses everything, and one that reads the file without its
/// first byte, disagree somewhere in every format.
#[test]
fn control_wrong_readers_are_caught() {
    let data = trigger_data();
    fn refuse(_: &[u8], _: &Value, _: &TriggerData) -> Result<String, String> {
        Err("no".into())
    }
    for (f, _) in READERS {
        assert!(!disagreements(f, refuse, &data).is_empty(), "{f}: refusing everything passed");
    }
    macro_rules! skip_first {
        ($read:path) => {{
            fn r(b: &[u8], p: &Value, d: &TriggerData) -> Result<String, String> {
                $read(b.get(1..).unwrap_or(&[]), p, d)
            }
            r as Reader
        }};
    }
    let skipping: &[(&str, Reader)] = &[
        ("w3e", skip_first!(read_w3e)),
        ("w3e-text", skip_first!(read_w3e_text)),
        ("wtg", skip_first!(read_wtg)),
        ("wct", skip_first!(read_wct)),
        ("wts", skip_first!(read_wts)),
        ("lossless", skip_first!(read_lossless)),
        ("triggerdata", skip_first!(read_triggerdata)),
        ("archivepath", skip_first!(read_archivepath)),
    ];
    for (f, read) in skipping {
        assert!(!disagreements(f, *read, &data).is_empty(), "{f}: skipping the first byte passed");
    }
}
