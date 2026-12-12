//! `w3proj pack --list-locale-tables` (w3proj.toml `[pack] list_locale_tables = true`): the packed map's import list
//! names the languages' string tables (`_Locales\deDE.w3mod\war3map.wts`) it doesn't name yet, so a World Editor save
//! keeps them; the entries there stay byte for byte, the project's own list as it is. Off by default. A campaign lists
//! its own war3campaign.wts tables in war3campaign.imp, and the option reaches its chapter maps.

use std::fs;
use std::path::{Path, PathBuf};

use mpq::Archive;
use w3proj::{PackOptions, Registry};

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures")
}

fn copy_dir(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for e in fs::read_dir(from).unwrap() {
        let e = e.unwrap();
        if e.file_type().unwrap().is_dir() {
            copy_dir(&e.path(), &to.join(e.file_name()));
        } else {
            fs::copy(e.path(), to.join(e.file_name())).unwrap();
        }
    }
}

fn scratch(test: &str) -> PathBuf {
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("pack-locale-tables-{test}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn put(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

const LISTED: PackOptions = PackOptions { prune: false, attributes: false, list_locale_tables: true };

fn pack(project: &Path, out: &Path, options: PackOptions) -> w3proj::PackReport {
    w3proj::pack_with(project, Some(out), &Registry::default(), options).unwrap()
}

/// An import list's entries (flags, path), read strictly: the count has to end where the bytes do.
fn entries(imp: &[u8]) -> Vec<(u8, String)> {
    let count = u32::from_le_bytes(imp[4..8].try_into().unwrap());
    let mut out = Vec::new();
    let mut p = 8;
    for _ in 0..count {
        let n = imp[p + 1..].iter().position(|&b| b == 0).unwrap();
        out.push((imp[p], String::from_utf8(imp[p + 1..p + 1 + n].to_vec()).unwrap()));
        p += n + 2;
    }
    assert_eq!(p, imp.len(), "the import list ends after its entries");
    out
}

fn file(map: &Path, name: &str) -> Vec<u8> {
    Archive::open(map).unwrap().read(name).unwrap()
}

#[test]
fn a_map_lists_its_unlisted_language_tables_only_when_asked() {
    let dir = scratch("map");
    let project = dir.join("mini");
    copy_dir(&fixtures().join("mini-map"), &project);
    let imp_json = project.join("map/war3map.imp.json");
    // The French table is listed already (in another case), the German one isn't.
    let listed = fs::read_to_string(&imp_json).unwrap().replace(
        "\"path\": \"war3mapImported\\\\listed.txt\"\n    }",
        "\"path\": \"war3mapImported\\\\listed.txt\"\n    },\n    {\n      \"flags\": 13,\n      \"path\": \"_locales\\\\FRFR.w3mod\\\\war3map.wts\"\n    }",
    );
    assert_ne!(listed, fs::read_to_string(&imp_json).unwrap(), "control: the French entry went in");
    fs::write(&imp_json, &listed).unwrap();
    put(&project.join("map/_Locales/deDE.w3mod/war3map.wts"), "STRING 1\r\n{\r\nDeutsch\r\n}\r\n");
    put(&project.join("map/_Locales/frFR.w3mod/war3map.wts"), "STRING 1\r\n{\r\nFrançais\r\n}\r\n");

    // Off (the default): the list as the project has it.
    let off = dir.join("off.w3x");
    let r = pack(&project, &off, PackOptions::default());
    assert!(r.listed_locale_tables.is_empty(), "{:?}", r.listed_locale_tables);
    let before = file(&off, "war3map.imp");
    assert_eq!(entries(&before).len(), 2);

    // On: the German table gets an entry with the editor's flags; the entries before stay byte for byte, the French one
    // isn't listed twice, the project's list is untouched, and packing again gives the same bytes.
    let on = dir.join("on.w3x");
    let r = pack(&project, &on, LISTED);
    assert_eq!(r.listed_locale_tables, ["war3map.imp: _Locales\\deDE.w3mod\\war3map.wts"]);
    let after = file(&on, "war3map.imp");
    assert_eq!(&after[8..before.len()], &before[8..], "the entries there stay byte for byte");
    assert_eq!(entries(&after)[..2], entries(&before)[..]);
    assert_eq!(entries(&after)[2..], [(21, "_Locales\\deDE.w3mod\\war3map.wts".to_string())]);
    assert_eq!(fs::read_to_string(&imp_json).unwrap(), listed, "the project's import list stays as it is");
    let again = dir.join("again.w3x");
    pack(&project, &again, LISTED);
    assert_eq!(fs::read(&again).unwrap(), fs::read(&on).unwrap());
    // The packed map reads back: its import list through the codec names the table.
    let verify = w3proj::verify(&on, &Registry::default(), None).unwrap();
    assert!(verify.ok(), "{:?}", verify.mismatches);

    // w3proj.toml's [pack] list_locale_tables = true does the same without the option.
    let manifest = project.join("w3proj.toml");
    let text = fs::read_to_string(&manifest).unwrap();
    fs::write(&manifest, text.replace("[pack]", "[pack]\nlist_locale_tables = true")).unwrap();
    let by_manifest = dir.join("manifest.w3x");
    let r = pack(&project, &by_manifest, PackOptions::default());
    assert_eq!(r.listed_locale_tables.len(), 1);
    assert_eq!(file(&by_manifest, "war3map.imp"), after);
    // A sync from a map into the project keeps the key (the manifest's pack settings are the project's).
    w3proj::unpack(&off, &project, &Registry::default(), &w3proj::UnpackOptions::default()).unwrap();
    assert!(w3proj::Manifest::load(&project).unwrap().pack.list_locale_tables, "a sync dropped list_locale_tables");
    fs::write(&manifest, text).unwrap();
    fs::write(&imp_json, &listed).unwrap();

    // Every table listed: nothing to add, the list as it was.
    let both = r#"{ "format": "w3proj.imports/1", "version": 1, "files": [
      { "flags": 13, "path": "war3mapImported\\listed.txt" },
      { "flags": 21, "path": "_Locales/deDE.w3mod/war3map.wts" },
      { "flags": 13, "path": "_Locales\\frFR.w3mod\\war3map.wts" } ] }"#;
    fs::write(&imp_json, both).unwrap();
    let all = dir.join("all.w3x");
    let r = pack(&project, &all, LISTED);
    assert!(r.listed_locale_tables.is_empty(), "{:?}", r.listed_locale_tables);
    assert_eq!(entries(&file(&all, "war3map.imp")).len(), 3);
}

/// Blizzard's maps unpack each language's table as one file whose name escapes the archive name's `/`
/// (`map/_Locales%2FdeDE.w3mod%2Fwar3map.wts`): pack packs it under that archive name, and lists it as it lists a folder
/// one; a list naming it with `\` counts as naming it.
#[test]
fn a_table_unpacked_as_one_escaped_file_is_listed_as_a_folder_one_is() {
    let dir = scratch("escaped");
    let project = dir.join("mini");
    copy_dir(&fixtures().join("mini-map"), &project);
    let table = "STRING 1\r\n{\r\nDeutsch\r\n}\r\n";
    put(&project.join("map/_Locales%2FdeDE.w3mod%2Fwar3map.wts"), table);
    put(&project.join("map/_Locales/frFR.w3mod/war3map.wts"), "STRING 1\r\n{\r\nFrançais\r\n}\r\n");
    let out = dir.join("escaped.w3x");
    let r = pack(&project, &out, LISTED);
    assert_eq!(r.listed_locale_tables, ["war3map.imp: _Locales/deDE.w3mod/war3map.wts", "war3map.imp: _Locales\\frFR.w3mod\\war3map.wts"]);
    assert_eq!(file(&out, "_Locales/deDE.w3mod/war3map.wts"), table.as_bytes(), "packed byte for byte under its archive name");
    // Listed already (with `\`): not listed twice.
    let imp_json = project.join("map/war3map.imp.json");
    let listed = fs::read_to_string(&imp_json).unwrap().replace(
        "\"path\": \"war3mapImported\\\\listed.txt\"\n    }",
        "\"path\": \"war3mapImported\\\\listed.txt\"\n    },\n    {\n      \"flags\": 13,\n      \"path\": \"_Locales\\\\deDE.w3mod\\\\war3map.wts\"\n    }",
    );
    assert_ne!(listed, fs::read_to_string(&imp_json).unwrap(), "control: the German entry went in");
    fs::write(&imp_json, &listed).unwrap();
    let r = pack(&project, &out, LISTED);
    assert_eq!(r.listed_locale_tables, ["war3map.imp: _Locales\\frFR.w3mod\\war3map.wts"]);
}

#[test]
fn a_missing_list_is_made_and_one_that_cant_be_read_whole_is_left_with_a_warning() {
    let dir = scratch("lists");
    let project = dir.join("mini");
    copy_dir(&fixtures().join("mini-map"), &project);
    put(&project.join("map/_Locales/deDE.w3mod/war3map.wts"), "STRING 1\r\n{\r\nDeutsch\r\n}\r\n");
    fs::remove_file(project.join("map/war3map.imp.json")).unwrap();
    let out = dir.join("made.w3x");
    let r = pack(&project, &out, LISTED);
    assert_eq!(r.listed_locale_tables.len(), 1);
    let made = file(&out, "war3map.imp");
    assert_eq!(&made[..4], &1u32.to_le_bytes(), "version 1, as the World Editor writes it");
    assert_eq!(entries(&made), [(21, "_Locales\\deDE.w3mod\\war3map.wts".to_string())]);

    // A raw war3map.imp whose entries don't end where its bytes do: left as it is, and said so.
    let damaged = [1u32.to_le_bytes().as_slice(), &2u32.to_le_bytes(), b"\x0dwar3mapImported\\a.txt\0"].concat();
    fs::write(project.join("map/war3map.imp"), &damaged).unwrap();
    let out = dir.join("damaged.w3x");
    let r = pack(&project, &out, LISTED);
    assert!(r.listed_locale_tables.is_empty());
    assert!(r.warnings.iter().any(|w| w.contains("war3map.imp can't be read whole")), "{:?}", r.warnings);
    assert_eq!(file(&out, "war3map.imp"), damaged);
    // Its control: whole, the same list gets the entry.
    let whole = [1u32.to_le_bytes().as_slice(), &1u32.to_le_bytes(), b"\x0dwar3mapImported\\a.txt\0"].concat();
    fs::write(project.join("map/war3map.imp"), &whole).unwrap();
    let r = pack(&project, &out, LISTED);
    assert_eq!(r.listed_locale_tables.len(), 1, "{:?}", r.warnings);
    assert_eq!(entries(&file(&out, "war3map.imp")).len(), 2);
}

#[test]
fn a_campaign_lists_its_own_tables_in_war3campaign_imp_and_its_chapters_theirs() {
    let dir = scratch("campaign");
    let project = dir.join("camp");
    copy_dir(&fixtures().join("mini-campaign"), &project);
    put(&project.join("map/_Locales/deDE.w3mod/war3campaign.wts"), "STRING 1\r\n{\r\nKampagne\r\n}\r\n");
    // A map's table in the campaign's archive isn't the campaign's: not listed there.
    put(&project.join("map/_Locales/deDE.w3mod/war3map.wts"), "STRING 1\r\n{\r\nnot the campaign's\r\n}\r\n");
    let chapter = project.join("maps/Chapter1.w3x");
    copy_dir(&fixtures().join("mini-map"), &chapter);
    put(&chapter.join("map/_Locales/deDE.w3mod/war3map.wts"), "STRING 1\r\n{\r\nKapitel\r\n}\r\n");

    let off = dir.join("off.w3n");
    assert!(pack(&project, &off, PackOptions::default()).listed_locale_tables.is_empty());
    let before = file(&off, "war3campaign.imp");

    let on = dir.join("on.w3n");
    let r = pack(&project, &on, LISTED);
    assert_eq!(
        r.listed_locale_tables,
        ["war3campaign.imp: _Locales\\deDE.w3mod\\war3campaign.wts", "maps/Chapter1.w3x/war3map.imp: _Locales\\deDE.w3mod\\war3map.wts"]
    );
    let after = file(&on, "war3campaign.imp");
    assert_eq!(entries(&after)[..entries(&before).len()], entries(&before)[..]);
    assert_eq!(entries(&after)[entries(&before).len()..], [(21, "_Locales\\deDE.w3mod\\war3campaign.wts".to_string())]);
    let inner = Archive::from_bytes(file(&on, "Chapter1.w3x")).unwrap();
    let chapter_imp = inner.read("war3map.imp").unwrap();
    assert!(entries(&chapter_imp).contains(&(21, "_Locales\\deDE.w3mod\\war3map.wts".to_string())));
    // Off, the chapter's list is as the project has it (control).
    let inner_off = Archive::from_bytes(file(&off, "Chapter1.w3x")).unwrap();
    assert!(!entries(&inner_off.read("war3map.imp").unwrap()).iter().any(|(_, p)| p.contains("_Locales")));
}
