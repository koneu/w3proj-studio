//! `w3proj game object|objects|field|model` end to end: the real binary, Node running the app's object data code
//! (app/src/headless/gamedata.ts), the installed game, on known ids (hfoo, AHbz). Without the game (W3PROJ_GAME, else the
//! main checkout's `.game-path`) the tests say so and pass; they fail under W3PROJ_REQUIRE_CORPUS=1.
mod common;

use std::path::Path;
use std::process::{Command, Output};

use serde_json::Value;

/// The game folder, or None when this machine has none set up (as tests/rebuild.rs finds it).
fn game() -> Option<String> {
    if let Ok(g) = std::env::var("W3PROJ_GAME") {
        return Some(g).filter(|g| g != "none");
    }
    let common = Command::new("git").args(["rev-parse", "--path-format=absolute", "--git-common-dir"]).current_dir(env!("CARGO_MANIFEST_DIR")).output().ok()?;
    let main = Path::new(String::from_utf8_lossy(&common.stdout).trim()).parent()?.to_path_buf();
    let text = std::fs::read_to_string(main.join(".game-path")).ok()?;
    let listed: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#')).collect();
    listed.iter().find(|l| Path::new(l).exists()).map(|l| l.to_string())
}

fn run(args: &[&str], game: &str) -> Output {
    let mut cmd = common::w3proj_cmd();
    cmd.arg("game").args(args).env("W3PROJ_GAME", game);
    cmd.output().unwrap()
}

fn out(o: &Output) -> String {
    assert!(o.status.success(), "failed: {}", String::from_utf8_lossy(&o.stderr));
    String::from_utf8_lossy(&o.stdout).into_owned()
}

/// An object's name in the installed game's language, read from the game's own string table (`file`) rather than through
/// the object data code under test: a German install calls hfoo "Fußsoldat".
fn name_of(game: &str, file: &str, id: &str) -> String {
    let text = out(&run(&["cat", file], game));
    let section = format!("[{id}]");
    let name = text.lines().map(str::trim).skip_while(|l| *l != section).skip(1).take_while(|l| !l.starts_with('[')).find_map(|l| l.strip_prefix("Name="));
    name.unwrap_or_else(|| panic!("{file} has no Name for {id}")).to_string()
}

fn footman(game: &str) -> String {
    name_of(game, "Units/HumanUnitStrings.txt", "hfoo")
}

fn blizzard(game: &str) -> String {
    name_of(game, "Units/HumanAbilityStrings.txt", "AHbz")
}

/// The line of `text` starting with `first` (a field's rawcode).
fn line<'a>(text: &'a str, first: &str) -> &'a str {
    text.lines().find(|l| l.split("  ").next() == Some(first)).unwrap_or_else(|| panic!("no line for {first} in:\n{text}"))
}

#[test]
fn object_shows_name_fields_and_leveled_values() {
    let Some(game) = game() else { return common::skip_or_fail("no game set up (W3PROJ_GAME or .game-path)") };
    let (footman, blizzard) = (footman(&game), blizzard(&game));
    let unit = out(&run(&["object", "hfoo"], &game));
    assert!(unit.starts_with(&format!("hfoo  units  {footman}  ")), "{unit}");
    assert!(line(&unit, "unam").ends_with(&format!("string  {footman}")));
    assert!(line(&unit, "uhpm").contains("int"), "the hit points field is named with its type");
    let ability = out(&run(&["object", "AHbz"], &game));
    assert!(ability.starts_with(&format!("AHbz  abilities  {blizzard}  ")), "{ability}");
    assert!(line(&ability, "amcs").ends_with("int  L1=75 L2=75 L3=75"), "a leveled field has a value per level");
    // JSON carries the same data in full.
    let json: Value = serde_json::from_str(&out(&run(&["object", "AHbz", "--json", "--all"], &game))).unwrap();
    assert_eq!(json["name"], blizzard);
    assert_eq!(json["kind"], "abilities");
    let amcs = json["fields"].as_array().unwrap().iter().find(|f| f["id"] == "amcs").unwrap();
    assert_eq!(amcs["values"].as_array().unwrap().len(), 3);
    // The kind is found from the id; --kind may name it.
    assert!(out(&run(&["object", "hfoo", "--kind", "units"], &game)).starts_with("hfoo  units"));
}

#[test]
fn object_refuses_what_isnt_there() {
    let Some(game) = game() else { return common::skip_or_fail("no game set up (W3PROJ_GAME or .game-path)") };
    let none = run(&["object", "zzzz"], &game);
    assert!(!none.status.success());
    assert!(String::from_utf8_lossy(&none.stderr).contains("no object \"zzzz\""));
    let wrong_kind = run(&["object", "hfoo", "--kind", "abilities"], &game);
    assert!(!wrong_kind.status.success(), "hfoo isn't an ability");
    let bad_kind = run(&["object", "hfoo", "--kind", "foo"], &game);
    assert!(!bad_kind.status.success());
}

#[test]
fn objects_lists_ids_with_names_and_searches() {
    let Some(game) = game() else { return common::skip_or_fail("no game set up (W3PROJ_GAME or .game-path)") };
    let (footman, blizzard) = (footman(&game), blizzard(&game));
    // Lower case: the search ignores case.
    let found = out(&run(&["objects", "--search", &footman.to_lowercase()], &game));
    assert!(found.lines().any(|l| l == format!("hfoo  units  {footman}")), "{found}");
    assert!(!found.contains(&blizzard), "the search keeps only matches");
    let abilities = out(&run(&["objects", "--kind", "abilities", "--search", &blizzard.to_lowercase()], &game));
    assert!(abilities.lines().any(|l| l == format!("AHbz  abilities  {blizzard}")), "{abilities}");
    assert!(abilities.lines().all(|l| l.contains("  abilities  ")), "--kind keeps one kind");
}

#[test]
fn field_says_what_it_is() {
    let Some(game) = game() else { return common::skip_or_fail("no game set up (W3PROJ_GAME or .game-path)") };
    let f = out(&run(&["field", "uhpm"], &game));
    assert!(f.starts_with("uhpm  units  "), "{f}");
    assert!(f.contains("UnitBalance.HP") && f.contains("int"), "{f}");
    let json: Value = serde_json::from_str(&out(&run(&["field", "amcs", "--json"], &game))).unwrap();
    assert_eq!(json[0]["kind"], "abilities");
    assert_eq!(json[0]["levels"], true);
    assert!(!run(&["field", "nope"], &game).status.success());
}

#[test]
fn model_names_the_path_per_mode_and_its_textures() {
    let Some(game) = game() else { return common::skip_or_fail("no game set up (W3PROJ_GAME or .game-path)") };
    let all = out(&run(&["model", "hfoo"], &game));
    for mode in ["sd", "hd", "de"] {
        assert!(all.lines().any(|l| l.starts_with(&format!("{mode}  umdl  units\\human\\Footman\\Footman")) && l.ends_with("Footman.mdx")), "{mode}: {all}");
    }
    let hd = out(&run(&["model", "hfoo", "--mode", "hd"], &game));
    assert!(!hd.lines().any(|l| l.starts_with("sd ")), "--mode picks one art set");
    assert!(hd.contains("Human_Footman_Main_Diffuse.tif  -> War3.w3mod:_HD.w3mod:"), "{hd}");
    assert!(hd.contains("[replaceable TeamColor]"));
    // A model path works too, and the same model has other textures in SD.
    let sd = out(&run(&["model", "Units/Human/Footman/Footman.mdx", "--mode", "sd"], &game));
    assert!(sd.contains("Textures\\Footman.blp  -> War3.w3mod:Textures/Footman.dds"), "{sd}");
    let json: Value = serde_json::from_str(&out(&run(&["model", "hfoo", "--mode", "sd", "--json"], &game))).unwrap();
    assert_eq!(json["modes"][0]["mode"], "sd");
    assert!(json["modes"][0]["models"][0]["textures"].as_array().unwrap().len() >= 2);
    let missing = out(&run(&["model", "Units/None/Nothing.mdx", "--mode", "sd"], &game));
    assert!(missing.contains("ERROR"), "a model the game lacks is said so: {missing}");
}
