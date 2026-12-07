//! `w3proj rebuild` end to end: the real binary, Node running the app's code (app/src/headless), the installed game.
//! On a copy of the mini map: what is made, what pack takes afterwards, what is skipped when nothing changed. Needs the
//! game (W3PROJ_GAME, else the main checkout's `.game-path`, as tests/gamepath.mjs finds it) and Node with the app's
//! packages installed: without the game the tests that need it say so and pass (they fail under W3PROJ_REQUIRE_CORPUS=1), as the corpus tests do. That the
//! files are the app's own bytes is app-smoke's `rebuildCli` (the app and the CLI on copies of one project).

mod common;

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

fn fixture() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/mini-map")
}

fn workdir(test: &str) -> PathBuf {
    // The gate runs these tests twice at once in one checkout (debug, and release on the corpus): a folder per build.
    let build = if cfg!(debug_assertions) { "" } else { "-release" };
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("rebuild-{test}{build}"));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn copy_dir(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for e in fs::read_dir(from).unwrap() {
        let e = e.unwrap();
        let target = to.join(e.file_name());
        if e.file_type().unwrap().is_dir() {
            copy_dir(&e.path(), &target);
        } else {
            fs::copy(e.path(), &target).unwrap();
        }
    }
}

/// The game folder, or None when this machine has none set up.
fn game() -> Option<String> {
    if let Ok(g) = std::env::var("W3PROJ_GAME") {
        return Some(g);
    }
    let common = Command::new("git")
        .args(["rev-parse", "--path-format=absolute", "--git-common-dir"])
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .output()
        .ok()?;
    let main = Path::new(String::from_utf8_lossy(&common.stdout).trim()).parent()?.to_path_buf();
    let text = fs::read_to_string(main.join(".game-path")).ok()?;
    // One folder per line; the first that exists wins (a checkout shared by a Windows and a Linux machine), as in tests/gamepath.mjs.
    let listed: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#')).collect();
    // None when none exists: a folder that isn't there is no game, and the tests say so (or fail, when required).
    listed.iter().find(|l| Path::new(l).exists()).map(|l| l.to_string())
}

/// Runs the CLI with `game`. A pack checks the GUI functions of map/triggers/ with the made-up TriggerData.txt the mini
/// map's triggers are written in (tests/fixtures/TriggerData.txt), not the game's, which doesn't know them.
fn w3proj(args: &[&str], game: &str) -> Output {
    let data = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/TriggerData.txt");
    let mut cmd = common::w3proj_cmd();
    cmd.args(args);
    if args.first() == Some(&"pack") {
        cmd.arg("--trigger-data").arg(&data);
    }
    cmd.env("W3PROJ_GAME", game).output().unwrap()
}

fn text(o: &Output) -> String {
    format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr))
}

fn s(p: &Path) -> &str {
    p.to_str().unwrap()
}

/// The derived files and the record, as bytes (None: not there).
fn derived(project: &Path) -> Vec<Option<Vec<u8>>> {
    ["map/war3map.wpm", "map/war3map.shd", "map/war3mapMap.blp", "map/war3map.mmp.json", "build/derived-from.json"]
        .iter()
        .map(|f| fs::read(project.join(f)).ok())
        .collect()
}

#[test]
fn rebuild_makes_what_pack_takes_skips_what_follows_and_records_only_when_all_follow() {
    let Some(game) = game() else {
        common::skip_or_fail("no game set up (W3PROJ_GAME or .game-path)");
        return;
    };
    let dir = workdir("cycle");
    let project = dir.join("project");
    copy_dir(&fixture(), &project);
    let pack = |label: &str| w3proj(&["pack", s(&project), "-o", s(&dir.join(format!("{label}.w3x")))], &game);

    // First run: no record yet, so everything is made, and recorded.
    let first = w3proj(&["rebuild", s(&project)], &game);
    let said = text(&first);
    assert!(first.status.success(), "{said}");
    for part in ["(pathing)", "(shadows)", "(minimap)", "(map script)"] {
        assert!(said.lines().any(|l| l.contains(part)), "no line for {part}: {said}");
    }
    assert!(said.contains("written    map/war3map.shd"), "{said}");
    assert!(project.join("build/derived-from.json").is_file(), "{said}");
    assert!(pack("first").status.success());

    // Nothing changed: pathing, shadows and the minimap are left as they are.
    let kept = derived(&project);
    let again = w3proj(&["rebuild", s(&project)], &game);
    assert!(again.status.success(), "{}", text(&again));
    assert!(text(&again).contains("skipped    pathing, shadows, minimap"), "{}", text(&again));
    assert_eq!(derived(&project), kept);

    // A doodad moved outside the app: pack refuses (the control: the record is what decides), a rebuild of the pathing
    // alone isn't recorded (shadows and the minimap don't follow yet), a whole one is.
    let doo = project.join("map/war3map.doo.json");
    let moved = fs::read_to_string(&doo).unwrap().replacen("64.0,", "320.0,", 1);
    fs::write(&doo, moved).unwrap();
    assert!(!pack("stale").status.success(), "pack took the derived files after the doodads changed");
    let only = w3proj(&["rebuild", s(&project), "--only=wpm"], &game);
    assert!(only.status.success(), "{}", text(&only));
    assert!(text(&only).contains("not recorded as up to date"), "{}", text(&only));
    assert!(!text(&only).contains("(map script)"), "--only=wpm made the script too: {}", text(&only));
    assert!(!pack("only-wpm").status.success(), "pack took shadows and minimap made before the move");
    let whole = w3proj(&["rebuild", s(&project)], &game);
    assert!(whole.status.success(), "{}", text(&whole));
    assert!(pack("rebuilt").status.success(), "{}", text(&pack("rebuilt")));
    let _ = fs::remove_dir_all(&dir);
}

/// The script's part sets the destructables' flag "placed by the game" in war3map.doo.json, a source of pathing, shadows
/// and the minimap: pack takes the project right after the rebuild, whether the three were made in the same run
/// (`--force`) or followed the old file until the script changed it (`--replace-script` on a project up to date).
#[test]
fn pack_takes_a_rebuild_whose_script_changed_the_doodads_flags() {
    let Some(game) = game() else {
        common::skip_or_fail("no game set up (W3PROJ_GAME or .game-path)");
        return;
    };
    let dir = workdir("script-flags");
    for (label, flag) in [("were-fresh", "--replace-script"), ("same-run", "--force")] {
        let project = dir.join(label);
        copy_dir(&fixture(), &project);
        let doo = project.join("map/war3map.doo.json");
        // The tree as if a script created it: the mini map's doesn't, so the script's part sets the flag (2).
        fs::write(&doo, fs::read_to_string(&doo).unwrap().replacen("\"flags\": 2", "\"flags\": 0", 1)).unwrap();
        if label == "were-fresh" {
            let first = w3proj(&["rebuild", s(&project)], &game);
            assert!(first.status.success(), "{}", text(&first));
        }
        let before = fs::read_to_string(&doo).unwrap();
        let o = w3proj(&["rebuild", s(&project), flag], &game);
        let said = text(&o);
        assert!(o.status.success(), "{label}: {said}");
        assert_ne!(fs::read_to_string(&doo).unwrap(), before, "{label}: control: the script's part changed the flags: {said}");
        assert!(said.contains("also written: map/war3map.doo.json"), "{label}: {said}");
        let pack = w3proj(&["pack", s(&project), "-o", s(&dir.join(format!("{label}.w3x")))], &game);
        assert!(pack.status.success(), "{label}: pack refused what the rebuild made: {}", text(&pack));
        // Really made, not only recorded.
        for part in ["(pathing)", "(shadows)", "(minimap)"] {
            assert!(said.lines().any(|l| (l.starts_with("written") || l.starts_with("unchanged")) && l.contains(part)), "{label}: no line for {part}: {said}");
        }
        // Nothing is left to do.
        let again = w3proj(&["rebuild", s(&project)], &game);
        assert!(text(&again).contains("skipped    pathing, shadows, minimap"), "{label}: {}", text(&again));
    }
    let _ = fs::remove_dir_all(&dir);
}

/// Shadows after a hand edit are updated where the cells changed since the last record, not made in whole: the cells the
/// World Editor baked elsewhere stay (the copy of the record's sources, build/derived/last-sources/). Controls: --force
/// makes them whole, and a record the app wrote since (no copy of its sources) does too.
#[test]
fn rebuild_updates_shadows_only_where_the_ground_changed_and_keeps_the_baked_cells() {
    let Some(game) = game() else {
        common::skip_or_fail("no game set up (W3PROJ_GAME or .game-path)");
        return;
    };
    let dir = workdir("shadows-update");
    let project = dir.join("project");
    copy_dir(&fixture(), &project);
    let shd = project.join("map/war3map.shd");
    let first = w3proj(&["rebuild", s(&project)], &game);
    assert!(first.status.success(), "{}", text(&first));
    let predicted = fs::read(&shd).unwrap();
    assert!(project.join("build/derived/last-sources/sources.json").is_file(), "the record's sources are kept");
    // The World Editor's own cells: every one other than the prediction.
    let baked: Vec<u8> = predicted.iter().enumerate().map(|(i, v)| (v ^ 0x5a) | (i as u8 & 1)).collect();
    let differs = |a: &[u8], b: &[u8]| a.iter().zip(b).filter(|(x, y)| x != y).count();

    // The ground edited by hand: a ridge. Only the cells it changes take the prediction.
    let w3e = project.join("map/war3map.w3e.txt");
    let text_w3e = fs::read_to_string(&w3e).unwrap();
    let start = text_w3e.find("[height]").unwrap();
    let end = text_w3e[start..].find("\n\n").unwrap() + start;
    fs::write(&w3e, format!("{}[height]\n0 900 0 0 0\n0 900 0 0 0\n0 900 0 0 0{}", &text_w3e[..start], &text_w3e[end..])).unwrap();
    fs::write(&shd, &baked).unwrap();
    let o = w3proj(&["rebuild", s(&project)], &game);
    let said = text(&o);
    assert!(o.status.success(), "{said}");
    assert!(said.contains("updated only where the terrain and doodads changed"), "{said}");
    let now = fs::read(&shd).unwrap();
    let (kept, changed) = (baked.len() - differs(&now, &baked), differs(&now, &baked));
    assert!(kept > 0 && changed > 0, "{kept} baked cells kept, {changed} changed: {said}");
    assert!(w3proj(&["rebuild", s(&project)], &game).status.success());
    assert!(text(&w3proj(&["rebuild", s(&project)], &game)).contains("skipped"), "recorded: the next rebuild has nothing to do");

    // --force: in whole, over the baked cells.
    fs::write(&shd, &baked).unwrap();
    let o = w3proj(&["rebuild", s(&project), "--force"], &game);
    assert!(o.status.success(), "{}", text(&o));
    assert!(!text(&o).contains("updated only where"), "{}", text(&o));
    assert_eq!(differs(&fs::read(&shd).unwrap(), &baked), baked.len(), "made in whole");

    // A record the app wrote since: no copy of its sources is the record's, so in whole.
    let record = project.join("build/derived-from.json");
    let doc = fs::read_to_string(&record).unwrap();
    fs::write(&record, doc.replacen("\"war3map.w3e.txt\": \"", "\"war3map.w3e.txt\": \"0", 1)).unwrap();
    fs::write(&shd, &baked).unwrap();
    let o = w3proj(&["rebuild", s(&project)], &game);
    assert!(o.status.success(), "{}", text(&o));
    assert!(!text(&o).contains("updated only where"), "{}", text(&o));
    assert_eq!(differs(&fs::read(&shd).unwrap(), &baked), baked.len(), "made in whole");
    let _ = fs::remove_dir_all(&dir);
}

/// `w3proj rebuild <campaign>` rebuilds every chapter map (maps/<folder>/, a project of its own) in one call; a chapter
/// that fails doesn't stop the others, and the run fails and names it.
#[test]
fn rebuild_of_a_campaign_rebuilds_every_chapter_in_one_call() {
    let Some(game) = game() else {
        common::skip_or_fail("no game set up (W3PROJ_GAME or .game-path)");
        return;
    };
    let dir = workdir("campaign");
    let campaign = dir.join("campaign");
    copy_dir(&fixture().join("../mini-campaign"), &campaign);
    for chapter in ["one", "two"] {
        copy_dir(&fixture(), &campaign.join("maps").join(chapter));
    }
    let o = w3proj(&["rebuild", s(&campaign), "--only=wpm,shd"], &game);
    let said = text(&o);
    assert!(o.status.success(), "{said}");
    assert!(said.contains("== maps/one/") && said.contains("== maps/two/"), "{said}");
    for chapter in ["one", "two"] {
        let made = campaign.join("maps").join(chapter).join("map/war3map.shd");
        assert!(made.is_file(), "{chapter}: {said}");
    }

    // A chapter that can't be rebuilt (its ground isn't readable): the other is still made, and the run fails.
    let (one, two) = (campaign.join("maps/one"), campaign.join("maps/two"));
    fs::remove_file(two.join("map/war3map.shd")).unwrap();
    fs::write(one.join("map/war3map.w3e.txt"), "not a terrain").unwrap();
    let o = w3proj(&["rebuild", s(&campaign), "--only=wpm,shd"], &game);
    let said = text(&o);
    assert!(!o.status.success(), "{said}");
    assert!(said.contains("not rebuilt: maps/one/") && !said.contains("not rebuilt: maps/one/, maps/two/"), "{said}");
    assert!(two.join("map/war3map.shd").is_file(), "the chapter after the failing one is made: {said}");
    let _ = fs::remove_dir_all(&dir);
}

/// A game folder that can't be read makes nothing (shadows would come out without the doodads' models) and says why.
#[test]
fn without_the_game_nothing_is_made() {
    let dir = workdir("no-game");
    let project = dir.join("project");
    copy_dir(&fixture(), &project);
    let o = w3proj(&["rebuild", s(&project)], s(&dir.join("no-such-game")));
    // Pathing, shadows and the minimap are kept, per part, with the reason (not an abort of the whole run); the
    // script needs the game's tables too and fails, so the run as a whole exits 1.
    assert!(!o.status.success(), "{}", text(&o));
    assert!(text(&o).contains("failed") && text(&o).contains("map script"), "{}", text(&o));
    assert!(text(&o).contains("kept"), "{}", text(&o));
    assert!(text(&o).contains("war3map.shd"), "{}", text(&o));
    assert!(text(&o).contains("--game"), "{}", text(&o));
    assert_eq!(derived(&project), derived(&fixture()));
    // Only the shadows asked for: nothing can be made, and it says so.
    let o = w3proj(&["rebuild", s(&project), "--only=shd"], s(&dir.join("no-such-game")));
    assert!(o.status.success(), "{}", text(&o));
    assert!(text(&o).contains("kept") && text(&o).contains("nothing was made"), "{}", text(&o));
    assert!(!text(&o).contains("error:"), "{}", text(&o));
    assert_eq!(derived(&project), derived(&fixture()));
    let _ = fs::remove_dir_all(&dir);
}

/// The game is there, but the only doodad model that casts a shadow can't be read (the map's own Trough0.mdx, broken
/// bytes on disk, which wins over the game's): the shadows would leave every doodad out, so the verdict (shadowmap.ts
/// shadowVerdict) keeps the stored war3map.shd, the line says kept and why, and the run still exits 0. The control,
/// without the broken model, writes the shadows over the same stored bytes.
#[test]
fn shadows_whose_models_are_all_unreadable_keep_the_stored_file() {
    let Some(game) = game() else {
        common::skip_or_fail("no game set up (W3PROJ_GAME or .game-path)");
        return;
    };
    let dir = workdir("shd-verdict");
    let stored: Vec<u8> = (0..4096u32).map(|i| (i.wrapping_mul(7) & 0xff) as u8).collect();
    let make = |name: &str, broken: bool| {
        let project = dir.join(name);
        copy_dir(&fixture(), &project);
        fs::write(project.join("map/war3map.shd"), &stored).unwrap();
        if broken {
            // LOtr (the mini map's trough, variation 0) is the one doodad with a shadow; ATtr is a destructable.
            let model = project.join("map/Doodads/LordaeronSummer/Props/Trough/Trough0.mdx");
            fs::create_dir_all(model.parent().unwrap()).unwrap();
            fs::write(&model, b"MDLXbroken-not-a-model").unwrap();
        }
        project
    };

    let project = make("broken", true);
    let o = w3proj(&["rebuild", s(&project), "--only=shd"], &game);
    let said = text(&o);
    assert!(o.status.success(), "a kept part isn't a failure: {said}");
    let line = said.lines().find(|l| l.contains("war3map.shd")).unwrap_or_else(|| panic!("no line for the shadows: {said}"));
    assert!(line.starts_with("kept"), "{said}");
    assert!(line.contains("none of the 1 doodad models could be read") && line.contains("the stored war3map.shd is kept"), "{said}");
    assert!(said.contains("not recorded as up to date"), "{said}");
    assert_eq!(fs::read(project.join("map/war3map.shd")).unwrap(), stored, "the stored shadows changed");

    let control = make("control", false);
    let o = w3proj(&["rebuild", s(&control), "--only=shd"], &game);
    assert!(o.status.success(), "{}", text(&o));
    assert!(text(&o).contains("written    map/war3map.shd"), "{}", text(&o));
    assert_ne!(fs::read(control.join("map/war3map.shd")).unwrap(), stored, "the control didn't write the shadows");
    let _ = fs::remove_dir_all(&dir);
}

/// The packed map's war3map.j.
fn packed_script(map: &Path, game: &str) -> String {
    let o = w3proj(&["cat", s(map), "war3map.j"], game);
    assert!(o.status.success(), "{}", text(&o));
    String::from_utf8_lossy(&o.stdout).into_owned()
}

/// (The packs here take `--keep-objects`: the mini map's hand-made doodads aren't on the editor's grids.)
/// `w3proj pack` makes the script Studio wrote last again before packing, so a second player added to war3map.w3i
/// outside the app reaches the packed war3map.j (its InitAllyPriorities is what the pack works out for the w3i:
/// allies.rs script_agrees gives no warning). Controls: --keep-script packs the stale script and warns; a script
/// edited by hand isn't made again (kept, with the warning).
#[test]
fn pack_makes_studios_script_again_and_keeps_one_edited_by_hand() {
    let Some(game) = game() else {
        common::skip_or_fail("no game set up (W3PROJ_GAME or .game-path)");
        return;
    };
    let dir = workdir("pack-script");
    let project = dir.join("project");
    copy_dir(&fixture(), &project);
    let script = project.join("map/war3map.j");
    // No script there: Studio writes its own, and records it (build/generated-script).
    fs::remove_file(&script).unwrap();
    let o = w3proj(&["rebuild", s(&project), "--only=script"], &game);
    assert!(o.status.success() && text(&o).contains("written    map/war3map.j"), "{}", text(&o));
    let studios = fs::read_to_string(&script).unwrap();
    assert!(!studios.contains("SetStartLocPrio("), "one player has no priorities: {studios}");
    // The triggers come from map/triggers/: the custom script header, the custom text and the GUI triggers.
    for made in ["function FooHelper takes nothing returns integer", "function InitTrig_Foo_Script takes nothing returns nothing", "call InitTrig_Foo_Init(", "gg_trg_Foo_Branch"] {
        assert!(studios.contains(made), "no {made:?} in the script made from map/triggers/: {studios}");
    }

    // Nothing changed: the pack makes the same script and writes nothing.
    let o = w3proj(&["pack", s(&project), "--keep-objects", "-o", s(&dir.join("same.w3x"))], &game);
    assert!(o.status.success(), "{}", text(&o));
    assert!(!text(&o).contains("warning:") && !text(&o).contains("written"), "{}", text(&o));
    assert_eq!(fs::read_to_string(&script).unwrap(), studios);

    // A second user player, near the first: both get the other as High.
    let info = project.join("map/war3map.w3i.json");
    let mut v: serde_json::Value = serde_json::from_str(&fs::read_to_string(&info).unwrap()).unwrap();
    let mut second = v["players"][0].clone();
    second["id"] = 1.into();
    second["start"] = serde_json::json!([0.0, 1280.0]);
    v["players"].as_array_mut().unwrap().push(second);
    fs::write(&info, serde_json::to_string_pretty(&v).unwrap()).unwrap();
    let prio = "call SetStartLocPrio( 0, 0, 1, MAP_LOC_PRIO_HIGH )";
    let stale = "InitAllyPriorities doesn't set the ally priorities";

    // Control: --keep-script packs the stale script, and the pack's check says so.
    let o = w3proj(&["pack", s(&project), "--keep-objects", "--keep-script", "-o", s(&dir.join("kept.w3x"))], &game);
    assert!(o.status.success() && text(&o).contains(stale), "{}", text(&o));
    assert!(!packed_script(&dir.join("kept.w3x"), &game).contains(prio));
    assert_eq!(fs::read_to_string(&script).unwrap(), studios);

    let o = w3proj(&["pack", s(&project), "--keep-objects", "-o", s(&dir.join("made.w3x"))], &game);
    let said = text(&o);
    assert!(o.status.success(), "{said}");
    assert!(said.contains("written    map/war3map.j (map script made again"), "{said}");
    assert!(!said.contains("warning:"), "the made script agrees with the w3i the pack worked out: {said}");
    let made = fs::read_to_string(&script).unwrap();
    assert!(made.contains(prio) && made.contains("call SetStartLocPrio( 1, 0, 0, MAP_LOC_PRIO_HIGH )"), "{made}");
    assert!(made.contains("call DefineStartLocation( 1, 0.0, 1280.0 )"), "the new player's start is in the script: {made}");
    assert_eq!(packed_script(&dir.join("made.w3x"), &game), made, "the pack took the script it made");

    // Edited by hand: not Studio's any more, so it stays as it is, with the warning, after a third player came.
    let edited = format!("{made}// my own line\n");
    fs::write(&script, &edited).unwrap();
    let mut third = v["players"][0].clone();
    third["id"] = 2.into();
    third["start"] = serde_json::json!([1280.0, 0.0]);
    v["players"].as_array_mut().unwrap().push(third);
    fs::write(&info, serde_json::to_string_pretty(&v).unwrap()).unwrap();
    let o = w3proj(&["pack", s(&project), "--keep-objects", "-o", s(&dir.join("edited.w3x"))], &game);
    assert!(o.status.success() && text(&o).contains(stale), "{}", text(&o));
    assert!(!text(&o).contains("written"), "{}", text(&o));
    assert_eq!(fs::read_to_string(&script).unwrap(), edited);
    assert_eq!(packed_script(&dir.join("edited.w3x"), &game), edited);
    let _ = fs::remove_dir_all(&dir);
}

/// A generated script (map/triggers/triggers.json "script": "generated", in build/derived/): `w3proj pack` makes it
/// again when it doesn't follow its sources (switched from a tracked file, a header edited outside the app, none there),
/// writes it into the store only (never map/), records what it was made from, and packs it. Controls: with `--game none`
/// nothing is made, so the stale script is refused (--allow-stale-script takes it) and a missing one is refused always.
#[test]
fn pack_makes_a_generated_script_in_the_store_and_records_it() {
    let Some(game) = game() else {
        common::skip_or_fail("no game set up (W3PROJ_GAME or .game-path)");
        return;
    };
    let dir = workdir("pack-generated");
    let project = dir.join("project");
    copy_dir(&fixture(), &project);
    w3proj::trigger_layout::set_script_mode(&project, w3proj::trigger_layout::ScriptMode::Generated).unwrap();
    let store = project.join("build/derived/war3map.j");
    assert!(store.is_file() && !project.join("map/war3map.j").exists());
    assert_eq!(w3proj::derived::check_script(&project).unwrap(), w3proj::derived::Freshness::Unknown, "a moved script follows nothing yet");
    let pack = |label: &str, extra: &[&str], game: &str| {
        let out = dir.join(format!("{label}.w3x"));
        // --keep-objects: the script is what this is about (the placed objects: pack_puts_the_placed_objects_…).
        let mut args = vec!["pack", s(&project), "--keep-objects", "-o", s(&out)];
        args.extend_from_slice(extra);
        (w3proj(&args, game), out)
    };
    let (o, out) = pack("first", &[], &game);
    assert!(o.status.success() && text(&o).contains("map script made again"), "{}", text(&o));
    assert_eq!(w3proj::derived::check_script(&project).unwrap(), w3proj::derived::Freshness::Fresh, "the generator recorded its sources: {}", text(&o));
    assert!(!project.join("map/war3map.j").exists(), "nothing written into map/");
    assert_eq!(packed_script(&out, &game), fs::read_to_string(&store).unwrap(), "the pack took the script in the store");

    // Follows its sources: packed as it is, the generator not started.
    let (o, _) = pack("same", &[], &game);
    assert!(o.status.success() && !text(&o).contains("made again"), "{}", text(&o));

    // The header edited outside the app: stale. Without the game nothing is made, so it is refused, or taken as it is.
    let header = project.join("map/triggers/header.j");
    fs::write(&header, format!("{}// edited outside\r\n", fs::read_to_string(&header).unwrap())).unwrap();
    let (o, _) = pack("refused", &["--game", "none"], &game);
    assert!(!o.status.success() && text(&o).contains("triggers/header.j changed") && text(&o).contains("--allow-stale-script"), "{}", text(&o));
    let (o, stale) = pack("stale", &["--game", "none", "--allow-stale-script"], &game);
    assert!(o.status.success() && !packed_script(&stale, &game).contains("// edited outside"), "{}", text(&o));
    // With the game: made again with the edit.
    let (o, out) = pack("edited", &[], &game);
    assert!(o.status.success(), "{}", text(&o));
    assert!(packed_script(&out, &game).contains("// edited outside"), "{}", text(&o));
    assert_eq!(w3proj::derived::check_script(&project).unwrap(), w3proj::derived::Freshness::Fresh);

    // None in the store (a fresh clone): refused without the game, whatever the flags; made with it.
    fs::remove_file(&store).unwrap();
    let (o, _) = pack("missing", &["--game", "none", "--allow-stale-script"], &game);
    assert!(!o.status.success() && text(&o).contains("missing"), "{}", text(&o));
    let (o, out) = pack("clone", &[], &game);
    assert!(o.status.success() && store.is_file(), "{}", text(&o));
    assert!(packed_script(&out, &game).contains("function InitTrig_Foo_Script takes nothing returns nothing"));
    let _ = fs::remove_dir_all(&dir);
}

/// Studio's script, but its generator can't run (no game to read the tables from): the pack goes on with the script
/// as it is and says why it wasn't made again.
#[test]
fn a_script_that_cant_be_made_again_is_packed_as_it_is_with_a_warning() {
    let Some(game) = game() else {
        common::skip_or_fail("no game set up (W3PROJ_GAME or .game-path)");
        return;
    };
    let dir = workdir("pack-script-no-game");
    let project = dir.join("project");
    copy_dir(&fixture(), &project);
    let script = project.join("map/war3map.j");
    fs::remove_file(&script).unwrap();
    let o = w3proj(&["rebuild", s(&project), "--only=script"], &game);
    assert!(o.status.success(), "{}", text(&o));
    let studios = fs::read(&script).unwrap();
    let o = w3proj(&["pack", s(&project), "-o", s(&dir.join("out.w3x"))], s(&dir.join("no-such-game")));
    assert!(o.status.success(), "{}", text(&o));
    assert!(text(&o).contains("warning: map script not made again"), "{}", text(&o));
    assert_eq!(fs::read(&script).unwrap(), studios);
    assert!(dir.join("out.w3x").is_file());
    let _ = fs::remove_dir_all(&dir);
}

/// A script that isn't the one Studio wrote last (map 15's, from elsewhere, with a function of its own) is kept by
/// `w3proj rebuild` (the control) and replaced with --force, whose line names the file and the code that is gone.
#[test]
fn rebuild_force_replaces_a_script_studio_did_not_write_and_says_so() {
    let Some(game) = game() else {
        common::skip_or_fail("no game set up (W3PROJ_GAME or .game-path)");
        return;
    };
    let dir = workdir("force-script");
    let project = dir.join("project");
    copy_dir(&fixture(), &project);
    let script = project.join("map/war3map.j");
    let foreign = format!("{}\nfunction MyOwnCode takes nothing returns nothing\nendfunction\n", fs::read_to_string(&script).unwrap());
    fs::write(&script, &foreign).unwrap();

    let o = w3proj(&["rebuild", s(&project), "--only=script"], &game);
    assert!(o.status.success(), "{}", text(&o));
    assert!(text(&o).contains("kept") && text(&o).contains("map/war3map.j"), "{}", text(&o));
    assert_eq!(fs::read_to_string(&script).unwrap(), foreign, "without --force the script stays");

    let o = w3proj(&["rebuild", s(&project), "--only=script", "--force"], &game);
    let said = text(&o);
    assert!(o.status.success(), "{said}");
    assert!(said.contains("written    map/war3map.j"), "{said}");
    assert!(said.contains("replacing a war3map.j that wasn't the script Studio wrote last"), "{said}");
    assert!(said.contains("MyOwnCode"), "the line names the code that is gone: {said}");
    let made = fs::read_to_string(&script).unwrap();
    assert!(!made.contains("MyOwnCode") && made.contains("function main takes nothing"), "{made}");

    // Now it's Studio's: a plain rebuild makes it again, with nothing replaced.
    let o = w3proj(&["rebuild", s(&project), "--only=script", "--force"], &game);
    assert!(o.status.success() && !text(&o).contains("replacing"), "{}", text(&o));
    assert_eq!(fs::read_to_string(&script).unwrap(), made);
    let _ = fs::remove_dir_all(&dir);
}

/// The files in `build/replaced-scripts/`: name → bytes (none when the folder isn't there).
fn backups(project: &Path) -> Vec<(String, Vec<u8>)> {
    let Ok(dir) = fs::read_dir(project.join("build/replaced-scripts")) else { return Vec::new() };
    let mut out: Vec<(String, Vec<u8>)> = dir.map(|e| e.unwrap()).map(|e| (e.file_name().to_string_lossy().into_owned(), fs::read(e.path()).unwrap())).collect();
    out.sort();
    out
}

/// `--replace-script` (the app's "Replace the script", with a backup instead of a checkpoint): a hand-edited script is
/// kept by a plain rebuild (the control), replaced with the flag, its old bytes in build/replaced-scripts/ (git-ignored),
/// and the next run is up to date and leaves the backup alone. A script that isn't UTF-8 (lossless strings from an old
/// code page) is kept aside byte for byte.
#[test]
fn rebuild_replace_script_backs_up_the_script_it_replaces() {
    let Some(game) = game() else {
        common::skip_or_fail("no game set up (W3PROJ_GAME or .game-path)");
        return;
    };
    let dir = workdir("replace-script");
    for (label, tail) in [("utf8", b"\n// my own line\nfunction MyOwnCode takes nothing returns nothing\nendfunction\n".to_vec()), ("cp1252", b"\n// caf\xe9 \xff\xfe not UTF-8\n".to_vec())] {
        let project = dir.join(label);
        copy_dir(&fixture(), &project);
        let script = project.join("map/war3map.j");
        let mut edited = fs::read(&script).unwrap();
        edited.extend_from_slice(&tail);
        fs::write(&script, &edited).unwrap();

        // Control: without the flag the script stays, and the line says so.
        let o = w3proj(&["rebuild", s(&project), "--only=script"], &game);
        assert!(o.status.success(), "{}", text(&o));
        assert!(text(&o).lines().any(|l| l.starts_with("kept") && l.contains("map/war3map.j")), "{}", text(&o));
        assert_eq!(fs::read(&script).unwrap(), edited, "{label}: a plain rebuild changed the script");
        assert!(backups(&project).is_empty());

        let o = w3proj(&["rebuild", s(&project), "--only=script", "--replace-script"], &game);
        let said = text(&o);
        assert!(o.status.success(), "{label}: {said}");
        assert!(said.contains("written    map/war3map.j"), "{label}: {said}");
        let made = fs::read(&script).unwrap();
        assert_ne!(made, edited, "{label}: not replaced");
        assert!(String::from_utf8_lossy(&made).contains("function main takes nothing"), "{label}");
        let kept = backups(&project);
        assert_eq!(kept.len(), 1, "{label}: {kept:?}");
        let (name, bytes) = &kept[0];
        assert!(name.starts_with("war3map.") && name.ends_with(".j"), "{label}: {name}");
        assert_eq!(bytes, &edited, "{label}: the backup isn't the old script byte for byte");
        assert!(said.contains(&format!("backup     build/replaced-scripts/{name}")), "{label}: {said}");
        let ignore = fs::read_to_string(project.join(".gitignore")).unwrap();
        assert!(ignore.lines().any(|l| l == "build/"), "{label}: {ignore}");

        // Studio's now: up to date, nothing backed up again, the backup untouched.
        let o = w3proj(&["rebuild", s(&project), "--only=script", "--replace-script"], &game);
        let said = text(&o);
        assert!(o.status.success(), "{label}: {said}");
        assert!(said.contains("up to date") && !said.contains("backup ") && !said.contains("replacing"), "{label}: {said}");
        assert_eq!(fs::read(&script).unwrap(), made);
        assert_eq!(backups(&project), kept, "{label}: the second run touched the backups");
    }
    let _ = fs::remove_dir_all(&dir);
}

/// `--replace-script` on a map without triggers (no map/triggers/, no war3map.wtg) is refused before anything is made, as
/// is one whose --only leaves the script out. Needs no game: nothing runs.
#[test]
fn rebuild_replace_script_without_triggers_is_refused() {
    let dir = workdir("replace-no-triggers");
    let project = dir.join("project");
    copy_dir(&fixture(), &project);
    let script = project.join("map/war3map.j");
    let edited = format!("{}// mine\n", fs::read_to_string(&script).unwrap());
    fs::write(&script, &edited).unwrap();

    let o = w3proj(&["rebuild", s(&project), "--only=wpm", "--replace-script"], "none");
    assert!(!o.status.success() && text(&o).contains("--only must name script"), "{}", text(&o));

    fs::remove_dir_all(project.join("map/triggers")).unwrap();
    assert!(!project.join("map/war3map.wtg").exists());
    let o = w3proj(&["rebuild", s(&project), "--replace-script"], "none");
    let said = text(&o);
    assert!(!o.status.success(), "{said}");
    assert!(said.contains("no triggers to make a map script from") && said.contains("nothing was replaced"), "{said}");
    assert!(!said.contains("written") && !said.contains("kept "), "refused before anything ran: {said}");
    assert_eq!(fs::read_to_string(&script).unwrap(), edited);
    assert!(backups(&project).is_empty());
    assert_eq!(derived(&project), derived(&fixture()));
    let _ = fs::remove_dir_all(&dir);
}

/// The mini map with vJASS in its header (libraries and scopes, nested) and no GUI triggers: its made-up GUI functions
/// aren't in the game, so a compile (pjass) would stop at them.
fn vjass_project(dir: &Path) -> PathBuf {
    let project = dir.join("project");
    copy_dir(&fixture(), &project);
    let triggers = project.join("map/triggers");
    fs::remove_file(triggers.join("Foo_Setup/Foo_Init.gui.json")).unwrap();
    fs::remove_file(triggers.join("Foo_Setup/Foo_Branch.gui.json")).unwrap();
    fs::write(triggers.join("Foo_Setup/order.txt"), "A_note.comment.json\n$fooList\nFoo_Script.j\n").unwrap();
    let header = triggers.join("header.j");
    let nested = [
        "library Lib",
        "    public function Top takes nothing returns nothing",
        "    endfunction",
        "    scope Inner",
        "        public function Deep takes nothing returns nothing",
        "        endfunction",
        "        private function Hid takes nothing returns nothing",
        "        endfunction",
        "        scope Innermost",
        "            public function Core takes nothing returns nothing",
        "            endfunction",
        "        endscope",
        "    endscope",
        "endlibrary",
        "",
        "scope Outer",
        "    public function Plain takes nothing returns nothing",
        "    endfunction",
        "    scope Nested",
        "        public function Z takes nothing returns nothing",
        "        endfunction",
        "    endscope",
        "endscope",
        "",
    ]
    .join("\r\n");
    fs::write(&header, format!("{}\r\n{nested}", fs::read_to_string(&header).unwrap().trim_end())).unwrap();
    project
}

/// A map whose triggers are vJASS: `w3proj rebuild` compiles the script with the game's JassHelper (through Proton on
/// Linux), as the app does, and the names it gives a public member of a scope nested in a library or in a scope are the
/// whole chain joined with "_" (the rule the vJASS completion uses: app/src/builtin/vjass/symbols.ts vjassExports, whose
/// unit test lists the same names). Control: the game's folder missing makes the part fail and says so, the script stays.
#[test]
fn rebuild_compiles_a_vjass_map_with_jasshelper() {
    if no_writable_prefix() {
        return;
    }
    let Some(game) = game() else {
        common::skip_or_fail("no game set up (W3PROJ_GAME or .game-path)");
        return;
    };
    let dir = workdir("vjass");
    let project = vjass_project(&dir);
    let script = project.join("map/war3map.j");
    let before = fs::read(&script).unwrap();

    // Control first: no JassHelper there (a folder without the game's files), nothing is replaced.
    let nowhere = dir.join("no-game");
    fs::create_dir_all(&nowhere).unwrap();
    let o = w3proj(&["rebuild", s(&project), "--only=script", "--force", "--game", s(&nowhere)], &game);
    assert!(!o.status.success(), "{}", text(&o));
    assert_eq!(fs::read(&script).unwrap(), before, "a failed compile leaves the script");

    let o = w3proj(&["rebuild", s(&project), "--only=script", "--force"], &game);
    let said = text(&o);
    assert!(o.status.success(), "{said}");
    assert!(said.contains("compiled with vJASS (JassHelper)"), "{said}");
    let compiled = fs::read_to_string(&script).unwrap();
    for name in ["Lib_Top", "Lib_Inner_Deep", "Lib_Inner_Innermost_Core", "Outer_Plain", "Outer_Nested_Z"] {
        assert!(compiled.contains(&format!("function {name} takes nothing returns nothing")), "{name} isn't in the compiled script");
    }
    // (A private member's name has extra underscores and varies with the run: not asserted, and not exported to other texts.)
    // The prefix is the whole chain: the scope's own name alone isn't a name there.
    assert!(!compiled.contains("function Inner_Deep ") && !compiled.contains("function Nested_Z "), "a name with the scope's alone");
    let _ = fs::remove_dir_all(&dir);
}

/// A vJASS script that makes JassHelper read a file of this computer (`//! import`) isn't compiled unless the user says
/// they trust the project (--trust). The JassHelper here is a file that can't run, in a copy of the game's folder made of
/// links outside any Steam prefix: with --trust the run gets as far as starting it, and fails there.
#[cfg(unix)]
#[test]
fn rebuild_runs_a_script_that_reads_files_only_with_trust() {
    let Some(game) = game() else {
        common::skip_or_fail("no game set up (W3PROJ_GAME or .game-path)");
        return;
    };
    let dir = workdir("vjass-trust");
    let project = vjass_project(&dir);
    let header = project.join("map/triggers/header.j");
    fs::write(&header, format!("{}//! import \"not-there.j\"\r\n", fs::read_to_string(&header).unwrap())).unwrap();
    let script = project.join("map/war3map.j");
    let before = fs::read(&script).unwrap();

    let fake = dir.join("game");
    fs::create_dir_all(fake.join("_retail_/x86_64/JassHelper")).unwrap();
    fs::write(fake.join("_retail_/x86_64/JassHelper/jasshelper.exe"), "no program").unwrap();
    for entry in fs::read_dir(&game).unwrap() {
        let entry = entry.unwrap();
        if entry.file_name() != "_retail_" {
            std::os::unix::fs::symlink(entry.path(), fake.join(entry.file_name())).unwrap();
        }
    }

    let o = w3proj(&["rebuild", s(&project), "--only=script", "--force", "--game", s(&fake)], &game);
    let said = text(&o);
    assert!(!o.status.success(), "{said}");
    assert!(said.contains("JassHelper wasn't started") && said.contains("//! import \"not-there.j\"") && said.contains("--trust"), "{said}");
    assert_eq!(fs::read(&script).unwrap(), before, "a refused compile leaves the script");

    let o = w3proj(&["rebuild", s(&project), "--only=script", "--force", "--trust", "--game", s(&fake)], &game);
    let said = text(&o);
    assert!(!o.status.success(), "{said}");
    assert!(!said.contains("JassHelper wasn't started") && said.contains("it isn't in a Steam prefix"), "{said}");
    assert_eq!(fs::read(&script).unwrap(), before, "a failed compile leaves the script");
    let _ = fs::remove_dir_all(&dir);
}

/// --replace-script of a vJASS map: the script that isn't Studio's is kept aside byte for byte, then compiled.
#[test]
fn rebuild_replace_script_of_a_vjass_map_compiles_it_and_backs_up_the_old_one() {
    if no_writable_prefix() {
        return;
    }
    let Some(game) = game() else {
        common::skip_or_fail("no game set up (W3PROJ_GAME or .game-path)");
        return;
    };
    let dir = workdir("replace-vjass");
    let project = vjass_project(&dir);
    let script = project.join("map/war3map.j");
    let edited = format!("{}// mine\n", fs::read_to_string(&script).unwrap());
    fs::write(&script, &edited).unwrap();

    let o = w3proj(&["rebuild", s(&project), "--only=script", "--replace-script"], &game);
    let said = text(&o);
    assert!(o.status.success(), "{said}");
    assert!(fs::read_to_string(&script).unwrap().contains("Lib_Inner_Deep"), "{said}");
    let kept = backups(&project);
    assert_eq!(kept.len(), 1, "{kept:?}");
    assert_eq!(kept[0].1, edited.as_bytes());
    let _ = fs::remove_dir_all(&dir);
}

/// A map with no script at all (made without one, its script deleted) gets one written into map/ before the pack, as
/// the app's packing does (map-script w3.script.forPack), whether its triggers are in map/triggers/ or it has none:
/// the game can't run a map without one. Controls: --keep-script and a generator that can't run pack it without one,
/// with the warnings.
#[test]
fn pack_writes_a_script_for_a_map_without_one() {
    let Some(game) = game() else {
        common::skip_or_fail("no game set up (W3PROJ_GAME or .game-path)");
        return;
    };
    let dir = workdir("pack-no-script");
    let missing = "warning: map/war3map.j is missing, so the packed map has no script";
    for triggers in [true, false] {
        let project = dir.join(format!("project-{triggers}"));
        copy_dir(&fixture(), &project);
        let script = project.join("map/war3map.j");
        fs::remove_file(&script).unwrap();
        if !triggers {
            fs::remove_dir_all(project.join("map/triggers")).unwrap();
        }
        let pack = |label: &str, extra: &[&str], game: &str| {
            let out = dir.join(format!("{label}-{triggers}.w3x"));
            let mut args = vec!["pack", s(&project), "-o", s(&out)];
            args.extend_from_slice(extra);
            (w3proj(&args, game), out)
        };

        // Controls first: nothing made, packed without a script, and said so.
        let (o, out) = pack("kept", &["--keep-script"], &game);
        assert!(o.status.success() && text(&o).contains(missing), "{}", text(&o));
        assert!(!script.exists() && !w3proj(&["ls", s(&out)], &game).stdout.windows(9).any(|w| w == b"war3map.j"));
        let (o, _) = pack("no-game", &[], s(&dir.join("no-such-game")));
        let said = text(&o);
        assert!(o.status.success() && said.contains("warning: the map has no script and none could be made") && said.contains(missing), "{said}");
        assert!(!script.exists());

        let (o, out) = pack("made", &[], &game);
        let said = text(&o);
        assert!(o.status.success(), "{said}");
        assert!(said.contains("written    map/war3map.j (the map had no script"), "{said}");
        assert!(!said.contains(missing) && !said.contains("none could be made"), "{said}");
        let made = fs::read_to_string(&script).unwrap();
        assert!(made.contains("function main takes nothing returns nothing"), "{made}");
        assert_eq!(made.contains("function InitTrig_Foo_Script takes nothing returns nothing"), triggers, "{made}");
        assert_eq!(packed_script(&out, &game), made, "the pack took the script it made");
    }
    let _ = fs::remove_dir_all(&dir);
}

/// `w3proj pack` says when the map has no script or no war3map.wtg, and packs it all the same (the library's
/// pack_warnings.rs holds what goes into the archive).
#[test]
fn pack_warns_about_a_missing_script_and_war3map_wtg() {
    let dir = workdir("pack-missing");
    let project = dir.join("project");
    copy_dir(&fixture(), &project);
    // [Refactored] Removed redundant control pack of unmodified mini-map (already covered in pack_warnings.rs and roundtrip.rs).
    fs::remove_file(project.join("map/war3map.j")).unwrap();
    fs::remove_dir_all(project.join("map/triggers")).unwrap();
    let out = dir.join("bare.w3x");
    let o = w3proj(&["pack", s(&project), "-o", s(&out)], "none");
    let said = String::from_utf8_lossy(&o.stderr).into_owned();
    assert!(o.status.success(), "{}", text(&o));
    assert!(said.contains("warning: map/war3map.j is missing, so the packed map has no script"), "{said}");
    assert!(said.contains("warning: map/war3map.wtg is missing"), "{said}");
    assert!(out.is_file());
    assert!(!project.join("map/war3map.j").exists() && !project.join("map/war3map.wtg").exists());
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn an_unknown_part_is_refused() {
    let dir = workdir("unknown-part");
    let project = dir.join("project");
    copy_dir(&fixture(), &project);
    let o = w3proj(&["rebuild", s(&project), "--only=wpm,pathing"], "none");
    assert!(!o.status.success());
    assert!(text(&o).contains("no part \"pathing\""), "{}", text(&o));
    let _ = fs::remove_dir_all(&dir);
}

/// A pack applies to the placed objects what the app's Pack Map does (the World Editor's rules on opening a map): a tree
/// off its grid is put on it and the project written, and the derived files that followed the project still count as
/// following it (the pack goes through, and the next one changes nothing). `--keep-objects` packs it as it is.
#[test]
fn pack_puts_the_placed_objects_on_their_grids_as_the_app_does() {
    let Some(game) = game() else {
        common::skip_or_fail("no game set up (W3PROJ_GAME or .game-path)");
        return;
    };
    let dir = workdir("pack-prepare");
    let project = dir.join("project");
    copy_dir(&fixture(), &project);
    // The mini map's first destructable, a tree wall with a pathing texture, moved off its grid.
    let doo = project.join("map/war3map.doo.json");
    let mut list: serde_json::Value = serde_json::from_slice(&fs::read(&doo).unwrap()).unwrap();
    assert_eq!(list["doodads"][0]["id"], "ATtr");
    let x = list["doodads"][0]["position"][0].as_f64().unwrap();
    let off = (x / 32.0).floor() * 32.0 + 13.0;
    list["doodads"][0]["position"][0] = off.into();
    fs::write(&doo, serde_json::to_vec_pretty(&list).unwrap()).unwrap();
    let made = w3proj(&["rebuild", s(&project)], &game);
    assert!(made.status.success(), "{}", text(&made));
    let stored = fs::read(&doo).unwrap();
    let placed_x = || serde_json::from_slice::<serde_json::Value>(&fs::read(&doo).unwrap()).unwrap()["doodads"][0]["position"][0].as_f64().unwrap();

    // Control: as it is.
    let kept = w3proj(&["pack", s(&project), "-o", s(&dir.join("kept.w3x")), "--keep-objects", "--keep-script"], &game);
    assert!(kept.status.success(), "{}", text(&kept));
    assert_eq!(fs::read(&doo).unwrap(), stored, "--keep-objects wrote the placed objects");

    let packed = w3proj(&["pack", s(&project), "-o", s(&dir.join("out.w3x"))], &game);
    let said = text(&packed);
    assert!(packed.status.success(), "{said}");
    assert!(said.contains("written    the placed objects in map/"), "{said}");
    let now = placed_x();
    assert!(now != off && now % 16.0 == 0.0, "the tree at {off} is at {now}: {said}");
    let again = w3proj(&["pack", s(&project), "-o", s(&dir.join("again.w3x"))], &game);
    assert!(again.status.success() && !text(&again).contains("written    the placed objects"), "{}", text(&again));
}

/// A pack without the game can't apply Snap and Fix Doodads on Load (they go by the game's tables and pathing textures):
/// it packs the placed objects as stored and says so, naming the fixes and that shadows follow the doodads as stored,
/// rather than giving other doodads and another war3map.shd than a pack with the game without a word. Control:
/// `--keep-objects` asks for exactly that, and says nothing. Needs no game.
#[test]
fn a_pack_without_the_game_says_the_doodad_fixes_were_left_out() {
    let dir = workdir("pack-prepare-no-game");
    let project = dir.join("project");
    copy_dir(&fixture(), &project);
    // A tree off its grid, which a pack with the game moves (pack_puts_the_placed_objects_on_their_grids_as_the_app_does).
    let doo = project.join("map/war3map.doo.json");
    let mut list: serde_json::Value = serde_json::from_slice(&fs::read(&doo).unwrap()).unwrap();
    let x = list["doodads"][0]["position"][0].as_f64().unwrap();
    list["doodads"][0]["position"][0] = ((x / 32.0).floor() * 32.0 + 13.0).into();
    fs::write(&doo, serde_json::to_vec_pretty(&list).unwrap()).unwrap();
    let stored = fs::read(&doo).unwrap();
    let pack = |name: &str, more: &[&str]| {
        let out = dir.join(name);
        let mut args = vec!["pack", s(&project), "-o", s(&out), "--keep-script", "--force-stale"];
        args.extend_from_slice(more);
        w3proj(&args, "none")
    };

    let kept = pack("kept.w3x", &["--keep-objects"]);
    assert!(kept.status.success(), "{}", text(&kept));
    assert!(!text(&kept).contains("placed objects packed as the project has them"), "{}", text(&kept));

    let packed = pack("out.w3x", &[]);
    let said = text(&packed);
    assert!(packed.status.success(), "{said}");
    assert!(said.contains("warning: placed objects packed as the project has them (--game none:"), "{said}");
    assert!(said.contains("put doodads on their grids") && said.contains("war3map.shd"), "{said}");
    assert_eq!(fs::read(&doo).unwrap(), stored, "the project's doodads as they were");
    let _ = fs::remove_dir_all(&dir);
}

/// A file of a packed map, by `w3proj cat`.
fn packed_file(map: &Path, name: &str) -> Vec<u8> {
    let o = common::w3proj_cmd().args(["cat", s(map), name]).output().unwrap();
    assert!(o.status.success(), "{}", text(&o));
    o.stdout
}

/// A split project on a clone without the game (docs/terrain-subterrains-spec.md, section 5): `w3proj rebuild` with the
/// game records what pathing and shadows need of it in .w3proj/derived-inputs.json (tracked, unlike build/); a copy
/// without build/ (a fresh clone) packs with the game switched off (W3PROJ_GAME=none) and the packed war3map.wpm and
/// war3map.shd are the bytes the app's code made with the game; the minimap, which isn't recorded, is left out and said.
/// `w3proj rebuild` without the game makes the same two from the record. Control: a clone without the record is refused
/// as before, naming the record.
#[test]
fn a_split_project_packs_pathing_and_shadows_without_the_game_from_its_record() {
    let Some(game) = game() else {
        common::skip_or_fail("no game set up (W3PROJ_GAME or .game-path)");
        return;
    };
    let dir = workdir("split-no-game");
    let project = dir.join("project");
    copy_dir(&fixture(), &project);
    let split = common::w3proj_cmd()
        .args(["terrain", "split", s(&project), "--rect", "sw:0,0,2,1", "--rect", "se:2,0,3,1", "--rect", "nw:0,1,2,2", "--rect", "ne:2,1,3,2"])
        .output()
        .unwrap();
    assert!(split.status.success(), "{}", text(&split));
    let made = w3proj(&["rebuild", s(&project)], &game);
    assert!(made.status.success(), "{}", text(&made));
    let store = project.join("build/derived");
    let (wpm, shd) = (fs::read(store.join("war3map.wpm")).unwrap(), fs::read(store.join("war3map.shd")).unwrap());
    let record = fs::read_to_string(project.join(".w3proj/derived-inputs.json")).expect("the rebuild recorded the game's facts");
    // The mini map's trough casts (its model's triangles are recorded, in the models' file the record names) and the
    // tree wall has a footprint.
    let meshes = fs::read(project.join(".w3proj/derived-meshes.bin")).expect("the models' file");
    assert!(meshes.starts_with(b"W3PMESH\0"));
    let trough: &[u8] = b"mesh:doodads\\lordaeronsummer\\props\\trough\\trough0.mdx";
    assert!(meshes.windows(trough.len()).any(|w| w == trough), "the trough in the models' file");
    assert!(record.contains(&format!("\"meshes\": {{\"file\":\".w3proj/derived-meshes.bin\",\"bytes\":{},", meshes.len())), "{record}");
    assert!(!record.contains("\"mesh:"), "{record}");
    assert!(record.contains("\"destructable:ATtr\""), "{record}");

    // A fresh clone: what git has (no build/), no game.
    let clone = |name: &str| {
        let c = dir.join(name);
        copy_dir(&project, &c);
        fs::remove_dir_all(c.join("build")).unwrap();
        c
    };
    let fresh = clone("clone");
    let out = dir.join("clone.w3x");
    let packed = w3proj(&["pack", s(&fresh), "-o", s(&out), "--keep-script"], "none");
    let said = text(&packed);
    assert!(packed.status.success(), "{said}");
    assert!(said.contains("made       war3map.wpm (pathing) before packing from .w3proj/derived-inputs.json"), "{said}");
    // The minimap isn't left out (the game crashes when a map without it is selected): it goes in blank.
    assert!(said.contains("war3mapMap.blp, war3map.mmp written blank into build/derived/"), "{said}");
    assert_eq!(packed_file(&out, "war3mapMap.blp"), w3proj::derived::BLANK_MINIMAP, "the packed minimap is the blank one");
    assert_eq!(packed_file(&out, "war3map.mmp"), w3proj::derived::BLANK_MINIMAP_ICONS, "no minimap icons");
    assert_eq!(packed_file(&out, "war3map.wpm"), wpm, "the packed pathing is the app's");
    assert_eq!(packed_file(&out, "war3map.shd"), shd, "the packed shadows are the app's");

    // `w3proj rebuild` without the game: the same two from the record, the minimap kept (none made).
    let rebuilt = clone("rebuilt");
    let o = w3proj(&["rebuild", s(&rebuilt), "--only=wpm,shd,minimap"], "none");
    let said = text(&o);
    assert!(o.status.success(), "{said}");
    assert!(said.contains("made from the game's facts in .w3proj/derived-inputs.json") && said.contains("kept       war3mapMap.blp (minimap)"), "{said}");
    assert_eq!(fs::read(rebuilt.join("build/derived/war3map.wpm")).unwrap(), wpm);
    assert_eq!(fs::read(rebuilt.join("build/derived/war3map.shd")).unwrap(), shd);
    assert!(!rebuilt.join("build/derived/war3mapMap.blp").exists());

    // A clone without the models' file (Git LFS not fetched, or not committed): refused, saying so; never packed as if
    // no model cast a shadow.
    let unfetched = clone("unfetched");
    fs::remove_file(unfetched.join(".w3proj/derived-meshes.bin")).unwrap();
    let o = w3proj(&["pack", s(&unfetched), "-o", s(&dir.join("unfetched.w3x")), "--keep-script"], "none");
    let said = text(&o);
    assert!(!o.status.success(), "{said}");
    assert!(said.contains(".w3proj/derived-meshes.bin is missing") && said.contains("git lfs pull"), "{said}");

    // Control: without the record the clone can't make them and is refused, as before, saying why.
    let bare = clone("bare");
    fs::remove_file(bare.join(".w3proj/derived-inputs.json")).unwrap();
    let o = w3proj(&["pack", s(&bare), "-o", s(&dir.join("bare.w3x")), "--keep-script"], "none");
    let said = text(&o);
    assert!(!o.status.success(), "{said}");
    assert!(said.contains("missing in build/derived/") && said.contains("there is no .w3proj/derived-inputs.json"), "{said}");
    let _ = fs::remove_dir_all(&dir);
}

/// W3_GATE_SKIP_PREFIX=1 (a CI runner of another Unix user, docs/ci-self-hosted.md): JassHelper runs through Proton in
/// the game's prefix, which that user can't write in. The tests that start it say so and are left out, as the app smoke
/// test's vjassCheck and scriptGenerated are (tests/gate.mjs).
fn no_writable_prefix() -> bool {
    let skip = std::env::var("W3_GATE_SKIP_PREFIX").is_ok_and(|v| v == "1");
    if skip {
        eprintln!("skipped: W3_GATE_SKIP_PREFIX=1 (JassHelper needs a writable Proton prefix)");
    }
    skip
}
